const {
  Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder,
  EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  ModalBuilder, TextInputBuilder, TextInputStyle, PermissionFlagsBits,
  MessageFlags
} = require("discord.js");

const express = require("express");
const { Pool } = require("pg");

const TOKEN = process.env.DISCORD_TOKEN;
const CLIENT_ID = process.env.CLIENT_ID;
const DATABASE_URL = process.env.DATABASE_URL;
const GUILD_IDS = (process.env.GUILD_ID || "")
  .split(",")
  .map(id => id.trim())
  .filter(Boolean);

const PORT = process.env.PORT || 10000;

if (!TOKEN || !CLIENT_ID || !DATABASE_URL) {
  console.error("Configure DISCORD_TOKEN, CLIENT_ID e DATABASE_URL.");
  process.exit(1);
}

const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

const defaultClasses = [
  { emoji: "💚", name: "HEALER", limit: null },
  { emoji: "🛡️", name: "TANK", limit: null },
  { emoji: "⚔️", name: "DPS", limit: null }
];

let events = {};
let settings = {};

// Fila simples para garantir ordem nas gravações simultâneas no banco.
let writeQueue = Promise.resolve();

function persistKey(key, payload) {
  const serialized = JSON.stringify(payload);

  writeQueue = writeQueue
    .then(() =>
      pool.query(
        `INSERT INTO bot_storage (key, value, updated_at)
         VALUES ($1, $2::jsonb, NOW())
         ON CONFLICT (key)
         DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
        [key, serialized]
      )
    )
    .catch(err => {
      console.error(`Erro ao salvar "${key}" no Neon:`, err.message);
    });

  return writeQueue;
}

function saveData() {
  return persistKey("events", events);
}

function saveSettings() {
  return persistKey("settings", settings);
}

async function initDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS bot_storage (
      key TEXT PRIMARY KEY,
      value JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  const res = await pool.query("SELECT key, value FROM bot_storage");

  for (const row of res.rows) {
    if (row.key === "events" && row.value && typeof row.value === "object") {
      events = row.value;
    }

    if (row.key === "settings" && row.value && typeof row.value === "object") {
      settings = row.value;
    }
  }

  console.log("Banco de dados Neon conectado e dados carregados.");
}

function getGuildEvents(guildId) {
  if (!events[guildId]) {
    events[guildId] = {};
  }

  return events[guildId];
}

function getGuildSettings(guildId) {
  if (!settings[guildId] || typeof settings[guildId] !== "object") {
    settings[guildId] = {
      classes: defaultClasses.map(c => ({ ...c })),
      templates: {}
    };
  }

  if (!Array.isArray(settings[guildId].classes) || !settings[guildId].classes.length) {
    settings[guildId].classes = defaultClasses.map(c => ({ ...c }));
  }

  if (!settings[guildId].templates || typeof settings[guildId].templates !== "object") {
    settings[guildId].templates = {};
  }

  return settings[guildId];
}

function findTemplateEntry(guildId, templateName) {
  const normalized = String(templateName || "").trim().toLowerCase();
  if (!normalized) return null;

  const templates = getGuildSettings(guildId).templates;
  for (const [key, tpl] of Object.entries(templates)) {
    if (
      key.toLowerCase() === normalized ||
      String(tpl?.name || "").toLowerCase() === normalized
    ) {
      return { key, tpl };
    }
  }

  return null;
}

function findTemplate(guildId, templateName) {
  return findTemplateEntry(guildId, templateName)?.tpl || null;
}

function extractTemplateTag(rawDescription) {
  const match = String(rawDescription || "").match(/\[template:\s*([^\]]+)\]/i);
  if (!match) {
    return { templateName: "", cleanDescription: rawDescription };
  }

  const templateName = match[1].trim();
  const cleanDescription = rawDescription
    .replace(match[0], "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return { templateName, cleanDescription };
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildEmojisAndStickers
  ]
});

const commands = [
  new SlashCommandBuilder()
    .setName("painel")
    .setDescription("Exibe o painel privado de eventos")
];

async function registerCommands() {
  const rest = new REST({ version: "10" }).setToken(TOKEN);
  const commandList = commands.map(c => c.toJSON());

  if (GUILD_IDS.length) {
    for (const guildId of GUILD_IDS) {
      await rest.put(
        Routes.applicationGuildCommands(CLIENT_ID, guildId),
        { body: commandList }
      );

      console.log(`Comando /painel registrado no servidor: ${guildId}`);
    }
  } else {
    await rest.put(
      Routes.applicationCommands(CLIENT_ID),
      { body: commandList }
    );

    console.log("Comando /painel registrado globalmente.");
  }
}

// Converte horário de Brasília (BRT / UTC-3) para timestamp Unix.
function getEventTimestamp(date, time) {
  const [day, month, year] = date.split("/").map(Number);
  const [hour, minute] = time.split(":").map(Number);

  return Math.floor(
    Date.UTC(year, month - 1, day, hour + 3, minute) / 1000
  );
}

// Resolve automaticamente emojis customizados pelo nome (ex: FULGURANTE ou :FULGURANTE:)
function resolveEmojiInput(rawEmoji, guild = null) {
  const trimmed = String(rawEmoji || "").trim();
  if (!trimmed) {
    throw new Error("Emoji vazio.");
  }

  // Já está no formato <:nome:id> ou <a:nome:id>
  if (/^<(a?):([a-zA-Z0-9_]+):(\d+)>$/.test(trimmed)) {
    return trimmed;
  }

  // Formato curto nome:id
  const shortMatch = trimmed.match(/^([a-zA-Z0-9_]+):(\d+)$/);
  if (shortMatch) {
    return `<:${shortMatch[1]}:${shortMatch[2]}>`;
  }

  // Se digitou :NOME: ou NOME, tenta achar nos emojis do servidor atual e depois no cache global do bot
  const colonNameMatch = trimmed.match(/^:([a-zA-Z0-9_]+):$/);
  const plainNameMatch = trimmed.match(/^([a-zA-Z0-9_]{2,})$/);
  const candidateName = colonNameMatch?.[1] || plainNameMatch?.[1];

  if (candidateName) {
    const lowerTarget = candidateName.toLowerCase();

    const guildEmoji = guild?.emojis?.cache?.find(
      e => e.name && e.name.toLowerCase() === lowerTarget
    );
    const globalEmoji =
      guildEmoji ||
      client.emojis.cache.find(
        e => e.name && e.name.toLowerCase() === lowerTarget
      );

    if (globalEmoji) {
      return globalEmoji.animated
        ? `<a:${globalEmoji.name}:${globalEmoji.id}>`
        : `<:${globalEmoji.name}:${globalEmoji.id}>`;
    }

    throw new Error(
      `Não encontrei um emoji customizado chamado "${candidateName}" nos servidores do bot. Verifique o nome ou cole o emoji no formato <:nome:id>.`
    );
  }

  return trimmed;
}

function parseButtonEmoji(rawEmoji) {
  const trimmed = String(rawEmoji || "").trim();
  const customMatch = trimmed.match(/^<(a?):([a-zA-Z0-9_]+):(\d+)>$/);

  if (customMatch) {
    return {
      animated: Boolean(customMatch[1]),
      name: customMatch[2],
      id: customMatch[3]
    };
  }

  return trimmed;
}

function formatClassesForInput(classes) {
  return classes
    .map(c =>
      c.limit ? `${c.emoji} | ${c.name} | ${c.limit}` : `${c.emoji} | ${c.name}`
    )
    .join("\n");
}

function makePanel(guildId) {
  const guildSettings = getGuildSettings(guildId);
  const templateEntries = Object.values(guildSettings.templates);

  const templatesText = templateEntries.length
    ? templateEntries
        .map(tpl => {
          const clsResumo = (tpl.classes || [])
            .map(c => `${c.emoji} ${c.name}${c.limit ? ` (${c.limit})` : ""}`)
            .join(", ");
          return `• **${tpl.name}**${tpl.title ? ` — _${tpl.title}_` : ""}\n  ${clsResumo || "_Sem classes_"}`;
        })
        .join("\n")
    : "_Nenhum template salvo ainda._";

  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setAuthor({
      name: "ALBION CONTENTS",
      iconURL: client.user.displayAvatarURL()
    })
    .setDescription(
      "⚔️ **PAINEL DE EVENTOS**\n\n" +
      "➕ Criar um novo evento.\n" +
      "📋 Salvar ou editar templates de eventos/classes.\n" +
      "👁️ Ver detalhes completos de um template salvo.\n" +
      "🗑️ Excluir um template salvo.\n" +
      "⚙️ Configurar classes padrão do servidor.\n\n" +
      `📋 **Templates salvos:**\n${templatesText}\n\n` +
      "💡 Dicas:\n" +
      "• Emojis do servidor podem ser escritos direto como `FULGURANTE` ou `:FULGURANTE:`.\n" +
      "• Para usar um template ao criar evento, inclua `[template:Nome]` na descrição.\n\n" +
      "Escolha uma opção abaixo."
    );

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("event_create")
      .setLabel("Criar Evento")
      .setEmoji("➕")
      .setStyle(ButtonStyle.Primary),

    new ButtonBuilder()
      .setCustomId("event_templates")
      .setLabel("Templates")
      .setEmoji("📋")
      .setStyle(ButtonStyle.Secondary),

    new ButtonBuilder()
      .setCustomId("template_view")
      .setLabel("Ver Template")
      .setEmoji("👁️")
      .setStyle(ButtonStyle.Secondary),

    new ButtonBuilder()
      .setCustomId("template_delete")
      .setLabel("Excluir Template")
      .setEmoji("🗑️")
      .setStyle(ButtonStyle.Danger),

    new ButtonBuilder()
      .setCustomId("event_settings")
      .setLabel("Configurar Classes")
      .setEmoji("⚙️")
      .setStyle(ButtonStyle.Secondary)
  );

  return {
    embeds: [embed],
    components: [row]
  };
}

function parseClasses(raw, guild = null) {
  const lines = raw
    .split("\n")
    .map(x => x.trim())
    .filter(Boolean);

  if (!lines.length) {
    throw new Error("Informe pelo menos uma classe.");
  }

  if (lines.length > 20) {
    throw new Error("O limite é de 20 classes.");
  }

  return lines.map(line => {
    const parts = line.split("|").map(part => part.trim());

    if (parts.length < 2 || parts.length > 3 || !parts[0] || !parts[1]) {
      throw new Error(
        `Formato inválido: "${line}". Use emoji | nome ou emoji | nome | vagas.`
      );
    }

    const [rawEmoji, name, limitRaw] = parts;
    const emoji = resolveEmojiInput(rawEmoji, guild);
    let limit = null;

    if (limitRaw !== undefined && limitRaw !== "") {
      if (!/^\d+$/.test(limitRaw) || Number(limitRaw) <= 0) {
        throw new Error(
          `Limite inválido na classe "${name}": "${limitRaw}". Informe um número inteiro maior que 0.`
        );
      }

      limit = Number(limitRaw);
    }

    return {
      emoji,
      name,
      limit,
      users: []
    };
  });
}

function makeEventEmbed(event) {
  const timestamp = getEventTimestamp(event.date, event.time);
  const isClosed = Boolean(event.closed);

  const embed = new EmbedBuilder()
    .setColor(isClosed ? 0x747f8d : 0x5865f2)
    .setAuthor({
      name: "ALBION CONTENTS",
      iconURL: client.user.displayAvatarURL()
    })
    .setTitle(isClosed ? `🔒 [ENCERRADO] ${event.title}` : event.title)
    .setDescription(
      `📅 **${event.date} às ${event.time} (BRT)**\n` +
      (isClosed
        ? "🔒 **Status:** Evento encerrado\n"
        : `⏳ **Tempo restante:** <t:${timestamp}:R>\n`) +
      `${event.description ? `📝 ${event.description}\n` : ""}\n` +
      "**Inscrições por classe**"
    )
    .setFooter({
      text: `Evento criado por ${event.createdByName}`
    })
    .setTimestamp(new Date(event.createdAt));

  for (const cls of event.classes) {
    const users = cls.users || [];
    const countLabel = cls.limit ? `${users.length}/${cls.limit}` : `${users.length}`;
    const fullTag = cls.limit && users.length >= cls.limit ? " (LOTADA)" : "";

    const mentions = users.length
      ? users.map(id => `<@${id}>`).join("\n")
      : "_Ninguém inscrito ainda_";

    embed.addFields({
      name: `${cls.emoji} ${cls.name} • ${countLabel}${fullTag}`,
      value: mentions.slice(0, 1024)
    });
  }

  return embed;
}

function makeEventComponents(event) {
  if (event.closed) {
    return [];
  }

  const rows = [];
  let current = new ActionRowBuilder();

  for (let i = 0; i < event.classes.length; i++) {
    const cls = event.classes[i];
    const users = cls.users || [];
    const isFull = Boolean(cls.limit && users.length >= cls.limit);

    const buttonLabel = cls.limit
      ? `${cls.name} (${users.length}/${cls.limit})`
      : cls.name;

    current.addComponents(
      new ButtonBuilder()
        .setCustomId(`join:${event.id}:${i}`)
        .setLabel(buttonLabel.slice(0, 80))
        .setEmoji(parseButtonEmoji(cls.emoji))
        .setStyle(isFull ? ButtonStyle.Secondary : ButtonStyle.Primary)
        .setDisabled(isFull)
    );

    if (current.components.length === 5) {
      rows.push(current);
      current = new ActionRowBuilder();
    }
  }

  if (current.components.length) {
    rows.push(current);
  }

  const actions = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`leave:${event.id}`)
      .setLabel("Sair")
      .setEmoji("🚪")
      .setStyle(ButtonStyle.Danger),

    new ButtonBuilder()
      .setCustomId(`edit:${event.id}`)
      .setLabel("Editar")
      .setEmoji("✏️")
      .setStyle(ButtonStyle.Secondary),

    new ButtonBuilder()
      .setCustomId(`close:${event.id}`)
      .setLabel("Encerrar")
      .setEmoji("🔒")
      .setStyle(ButtonStyle.Secondary)
  );

  // Garante que a linha de ações sempre tenha espaço (máx. 5 ActionRows por mensagem).
  if (rows.length >= 5) {
    rows.pop();
  }

  rows.push(actions);

  return rows;
}

function buildModal(customId, guildId, event = null) {
  const modal = new ModalBuilder()
    .setCustomId(customId)
    .setTitle(event ? "Editar evento" : "Criar evento");

  const defaultClassesText = formatClassesForInput(
    getGuildSettings(guildId).classes
  );

  const fields = [
    [
      "title",
      "Título do evento",
      TextInputStyle.Short,
      event?.title || "",
      "Nome do evento",
      true
    ],
    [
      "date",
      "Data (BRT)",
      TextInputStyle.Short,
      event?.date || "",
      "DD/MM/AAAA",
      true
    ],
    [
      "time",
      "Horário (BRT / UTC-3)",
      TextInputStyle.Short,
      event?.time || "",
      "HH:MM",
      true
    ],
    [
      "description",
      "Descrição",
      TextInputStyle.Paragraph,
      event?.description || "",
      event ? "Informações do evento" : "Informações (opcional: [template:Nome])",
      false
    ],
    [
      "classes",
      "Classes (emoji | nome | vagas opcional)",
      TextInputStyle.Paragraph,
      event ? formatClassesForInput(event.classes) : defaultClassesText,
      "FULGURANTE | DPS | 5\n🛡️ | TANK | 1\n💚 | HEALER | 2",
      true
    ]
  ];

  for (const [
    id,
    label,
    style,
    value,
    placeholder,
    required
  ] of fields) {
    const input = new TextInputBuilder()
      .setCustomId(id)
      .setLabel(label)
      .setStyle(style)
      .setRequired(required)
      .setMaxLength(
        id === "description" || id === "classes" ? 1000 : 100
      )
      .setPlaceholder(placeholder);

    if (value) {
      input.setValue(value.slice(0, 1000));
    }

    modal.addComponents(
      new ActionRowBuilder().addComponents(input)
    );
  }

  return modal;
}

function buildTemplateModal(guildId) {
  const modal = new ModalBuilder()
    .setCustomId("template_modal")
    .setTitle("Salvar ou editar template");

  const defaultClassesText = formatClassesForInput(
    getGuildSettings(guildId).classes
  );

  const fields = [
    [
      "name",
      "Nome do template",
      TextInputStyle.Short,
      "",
      "Ex: Avalon, ZvZ, HCE",
      true
    ],
    [
      "title",
      "Título padrão do evento (opcional)",
      TextInputStyle.Short,
      "",
      "Ex: Dungeon Avalônica 8.3",
      false
    ],
    [
      "description",
      "Descrição padrão (opcional)",
      TextInputStyle.Paragraph,
      "",
      "Regras, IP mínimo, call, etc.",
      false
    ],
    [
      "classes",
      "Classes (emoji | nome | vagas opcional)",
      TextInputStyle.Paragraph,
      defaultClassesText,
      "FULGURANTE | DPS | 5\n🛡️ | TANK | 1\n💚 | HEALER | 2",
      true
    ]
  ];

  for (const [
    id,
    label,
    style,
    value,
    placeholder,
    required
  ] of fields) {
    const input = new TextInputBuilder()
      .setCustomId(id)
      .setLabel(label)
      .setStyle(style)
      .setRequired(required)
      .setMaxLength(
        id === "description" || id === "classes" ? 1000 : 100
      )
      .setPlaceholder(placeholder);

    if (value) {
      input.setValue(value.slice(0, 1000));
    }

    modal.addComponents(
      new ActionRowBuilder().addComponents(input)
    );
  }

  return modal;
}

function buildViewTemplateModal(guildId) {
  const modal = new ModalBuilder()
    .setCustomId("template_view_modal")
    .setTitle("Ver detalhes do template");

  const savedNames = Object.values(getGuildSettings(guildId).templates)
    .map(t => t.name)
    .filter(Boolean);

  const input = new TextInputBuilder()
    .setCustomId("name")
    .setLabel("Nome do template")
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(100)
    .setPlaceholder(
      savedNames.length ? `Ex: ${savedNames.slice(0, 3).join(", ")}` : "Digite o nome do template"
    );

  modal.addComponents(
    new ActionRowBuilder().addComponents(input)
  );

  return modal;
}

function buildDeleteTemplateModal(guildId) {
  const modal = new ModalBuilder()
    .setCustomId("template_delete_modal")
    .setTitle("Excluir template");

  const savedNames = Object.values(getGuildSettings(guildId).templates)
    .map(t => t.name)
    .filter(Boolean);

  const input = new TextInputBuilder()
    .setCustomId("name")
    .setLabel("Nome do template para excluir")
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(100)
    .setPlaceholder(
      savedNames.length ? `Ex: ${savedNames.slice(0, 3).join(", ")}` : "Digite o nome do template"
    );

  modal.addComponents(
    new ActionRowBuilder().addComponents(input)
  );

  return modal;
}

function buildSettingsModal(guildId) {
  const modal = new ModalBuilder()
    .setCustomId("settings_modal")
    .setTitle("Configurar classes");

  const input = new TextInputBuilder()
    .setCustomId("classes")
    .setLabel("Classes padrão (emoji | nome | vagas)")
    .setStyle(TextInputStyle.Paragraph)
    .setRequired(true)
    .setMaxLength(1000)
    .setValue(formatClassesForInput(getGuildSettings(guildId).classes))
    .setPlaceholder(
      "FULGURANTE | DPS | 5\n🛡️ | TANK | 1\n💚 | HEALER | 2"
    );

  modal.addComponents(
    new ActionRowBuilder().addComponents(input)
  );

  return modal;
}

function validDateTime(date, time) {
  if (!/^\d{2}\/\d{2}\/\d{4}$/.test(date)) {
    return false;
  }

  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    return false;
  }

  const [d, m, y] = date.split("/").map(Number);
  const check = new Date(y, m - 1, d);

  return (
    check.getFullYear() === y &&
    check.getMonth() === m - 1 &&
    check.getDate() === d
  );
}

async function refreshEvent(event) {
  try {
    const channel = await client.channels.fetch(event.channelId);

    if (!channel || !channel.isTextBased()) {
      return;
    }

    const message = await channel.messages.fetch(event.messageId);

    await message.edit({
      embeds: [makeEventEmbed(event)],
      components: makeEventComponents(event)
    });
  } catch (error) {
    console.error(
      "Erro ao atualizar evento:",
      error.message
    );
  }
}

async function checkEventNotifications() {
  const now = Math.floor(Date.now() / 1000);

  for (const guildEvents of Object.values(events)) {
    for (const event of Object.values(guildEvents || {})) {
      if (!event || event.noticeSent || event.closed) {
        continue;
      }

      const difference =
        getEventTimestamp(event.date, event.time) - now;

      if (difference > 0 && difference <= 30 * 60) {
        const userIds = [
          ...new Set(
            event.classes.flatMap(cls => cls.users || [])
          )
        ];

        try {
          const channel = await client.channels.fetch(
            event.channelId
          );

          if (!channel || !channel.isTextBased() || !channel.isSendable()) {
            continue;
          }

          const mentions = userIds
            .map(id => `<@${id}>`)
            .join(" ");

          const embed = new EmbedBuilder()
            .setColor(0xffa500)
            .setTitle("⏰ EVENTO COMEÇANDO EM BREVE!")
            .setDescription(
              `**${event.title}**\n\n` +
              `📅 ${event.date} às ${event.time} (BRT)\n` +
              "⏳ Faltam aproximadamente 30 minutos!\n\n" +
              `${mentions || "Nenhum jogador inscrito."}`
            )
            .setTimestamp();

          await channel.send({
            embeds: [embed],
            allowedMentions: { users: userIds }
          });

          event.noticeSent = true;
          event.noticeSentAt = new Date().toISOString();

          await saveData();

          console.log(`Aviso enviado: ${event.title}`);
        } catch (error) {
          console.error(
            `Erro no aviso do evento ${event.title}:`,
            error.message
          );
        }
      }
    }
  }
}

client.on("interactionCreate", async interaction => {
  try {
    if (!interaction.guildId) {
      if (interaction.isRepliable()) {
        await interaction.reply({
          content: "Este recurso só funciona dentro de um servidor.",
          flags: MessageFlags.Ephemeral
        });
      }

      return;
    }

    const guildId = interaction.guildId;
    const guildEvents = getGuildEvents(guildId);

    // COMANDO /PAINEL (DISPONÍVEL PARA TODOS, VISÍVEL APENAS PARA QUEM USOU)
    if (
      interaction.isChatInputCommand() &&
      interaction.commandName === "painel"
    ) {
      return interaction.reply({
        ...makePanel(guildId),
        flags: MessageFlags.Ephemeral
      });
    }

    // BOTÃO CRIAR EVENTO
    if (
      interaction.isButton() &&
      interaction.customId === "event_create"
    ) {
      return interaction.showModal(
        buildModal("event_modal:new", guildId)
      );
    }

    // BOTÃO TEMPLATES
    if (
      interaction.isButton() &&
      interaction.customId === "event_templates"
    ) {
      return interaction.showModal(
        buildTemplateModal(guildId)
      );
    }

    // BOTÃO VER TEMPLATE
    if (
      interaction.isButton() &&
      interaction.customId === "template_view"
    ) {
      const templates = getGuildSettings(guildId).templates;
      if (!Object.keys(templates).length) {
        return interaction.reply({
          content: "Não há nenhum template salvo neste servidor.",
          flags: MessageFlags.Ephemeral
        });
      }

      return interaction.showModal(
        buildViewTemplateModal(guildId)
      );
    }

    // EXIBIR DETALHES DO TEMPLATE
    if (
      interaction.isModalSubmit() &&
      interaction.customId === "template_view_modal"
    ) {
      const targetName = interaction.fields
        .getTextInputValue("name")
        .trim();

      const tpl = findTemplate(guildId, targetName);
      if (!tpl) {
        return interaction.reply({
          content: `Template "${targetName}" não encontrado neste servidor.`,
          flags: MessageFlags.Ephemeral
        });
      }

      const formattedClasses = formatClassesForInput(tpl.classes || []);
      const details =
        `📋 **Template:** ${tpl.name}\n` +
        `🏷️ **Título padrão:** ${tpl.title || "_não definido_"}\n` +
        `📝 **Descrição padrão:** ${tpl.description || "_não definida_"}\n` +
        `⚔️ **Classes:**\n\`\`\`\n${formattedClasses || "_nenhuma_"}\n\`\`\``;

      return interaction.reply({
        content: details,
        flags: MessageFlags.Ephemeral
      });
    }

    // BOTÃO EXCLUIR TEMPLATE
    if (
      interaction.isButton() &&
      interaction.customId === "template_delete"
    ) {
      const templates = getGuildSettings(guildId).templates;
      if (!Object.keys(templates).length) {
        return interaction.reply({
          content: "Não há nenhum template salvo neste servidor.",
          flags: MessageFlags.Ephemeral
        });
      }

      return interaction.showModal(
        buildDeleteTemplateModal(guildId)
      );
    }

    // CONFIRMAR EXCLUSÃO DE TEMPLATE
    if (
      interaction.isModalSubmit() &&
      interaction.customId === "template_delete_modal"
    ) {
      const targetName = interaction.fields
        .getTextInputValue("name")
        .trim();

      const found = findTemplateEntry(guildId, targetName);
      if (!found) {
        return interaction.reply({
          content: `Template "${targetName}" não encontrado neste servidor.`,
          flags: MessageFlags.Ephemeral
        });
      }

      const guildSettings = getGuildSettings(guildId);
      const removedLabel = found.tpl?.name || found.key;
      delete guildSettings.templates[found.key];

      await saveSettings();

      return interaction.reply({
        content: `🗑️ Template **${removedLabel}** excluído com sucesso!`,
        flags: MessageFlags.Ephemeral
      });
    }

    // SALVAR OU EDITAR TEMPLATE
    if (
      interaction.isModalSubmit() &&
      interaction.customId === "template_modal"
    ) {
      try {
        const name = interaction.fields
          .getTextInputValue("name")
          .trim();

        const title = interaction.fields
          .getTextInputValue("title")
          .trim();

        const description = interaction.fields
          .getTextInputValue("description")
          .trim();

        const classes = parseClasses(
          interaction.fields.getTextInputValue("classes"),
          interaction.guild
        ).map(c => ({
          emoji: c.emoji,
          name: c.name,
          limit: c.limit
        }));

        if (!name) {
          return interaction.reply({
            content: "Informe um nome para o template.",
            flags: MessageFlags.Ephemeral
          });
        }

        const guildSettings = getGuildSettings(guildId);
        const existingEntry = findTemplateEntry(guildId, name);
        const storageKey = existingEntry ? existingEntry.key : name;

        guildSettings.templates[storageKey] = {
          name,
          title,
          description,
          classes,
          updatedBy: interaction.user.id,
          updatedAt: new Date().toISOString()
        };

        await saveSettings();

        return interaction.reply({
          content: `📋 Template **${name}** salvo com sucesso! Para usá-lo, inclua \`[template:${name}]\` na descrição ao criar um evento.`,
          flags: MessageFlags.Ephemeral
        });
      } catch (error) {
        return interaction.reply({
          content: error.message,
          flags: MessageFlags.Ephemeral
        });
      }
    }

    // BOTÃO CONFIGURAR CLASSES
    if (
      interaction.isButton() &&
      interaction.customId === "event_settings"
    ) {
      if (
        !interaction.memberPermissions?.has(
          PermissionFlagsBits.ManageGuild
        )
      ) {
        return interaction.reply({
          content: "Somente administradores podem configurar as classes.",
          flags: MessageFlags.Ephemeral
        });
      }

      return interaction.showModal(
        buildSettingsModal(guildId)
      );
    }

    // SALVAR CONFIGURAÇÃO DE CLASSES
    if (
      interaction.isModalSubmit() &&
      interaction.customId === "settings_modal"
    ) {
      if (
        !interaction.memberPermissions?.has(
          PermissionFlagsBits.ManageGuild
        )
      ) {
        return interaction.reply({
          content: "Você não tem permissão para alterar as classes.",
          flags: MessageFlags.Ephemeral
        });
      }

      try {
        const classes = parseClasses(
          interaction.fields.getTextInputValue("classes"),
          interaction.guild
        );

        getGuildSettings(guildId).classes = classes.map(c => ({
          emoji: c.emoji,
          name: c.name,
          limit: c.limit
        }));

        await saveSettings();

        return interaction.reply({
          content: "⚙️ Classes, emojis e limites salvos neste servidor!",
          flags: MessageFlags.Ephemeral
        });
      } catch (error) {
        return interaction.reply({
          content: error.message,
          flags: MessageFlags.Ephemeral
        });
      }
    }

    // INSCREVER-SE EM UMA CLASSE
    if (
      interaction.isButton() &&
      interaction.customId.startsWith("join:")
    ) {
      const [, eventId, classIndexText] =
        interaction.customId.split(":");

      const event = guildEvents[eventId];
      const classIndex = Number(classIndexText);

      if (!event || !event.classes[classIndex]) {
        return interaction.reply({
          content: "Evento não encontrado neste servidor.",
          flags: MessageFlags.Ephemeral
        });
      }

      if (event.closed) {
        return interaction.reply({
          content: "Este evento já foi encerrado.",
          flags: MessageFlags.Ephemeral
        });
      }

      const targetClass = event.classes[classIndex];
      targetClass.users = targetClass.users || [];

      if (targetClass.users.includes(interaction.user.id)) {
        return interaction.reply({
          content: `Você já está inscrito em ${targetClass.emoji} ${targetClass.name}.`,
          flags: MessageFlags.Ephemeral
        });
      }

      if (targetClass.limit && targetClass.users.length >= targetClass.limit) {
        return interaction.reply({
          content: `As vagas para ${targetClass.emoji} ${targetClass.name} já estão esgotadas (${targetClass.users.length}/${targetClass.limit}).`,
          flags: MessageFlags.Ephemeral
        });
      }

      for (const cls of event.classes) {
        cls.users = (cls.users || []).filter(
          id => id !== interaction.user.id
        );
      }

      targetClass.users.push(interaction.user.id);

      await saveData();

      await refreshEvent(event);

      return interaction.reply({
        content:
          `Inscrição confirmada: ` +
          `${targetClass.emoji} ` +
          `${targetClass.name}.`,
        flags: MessageFlags.Ephemeral
      });
    }

    // SAIR DO EVENTO
    if (
      interaction.isButton() &&
      interaction.customId.startsWith("leave:")
    ) {
      const eventId = interaction.customId.split(":")[1];
      const event = guildEvents[eventId];

      if (!event) {
        return interaction.reply({
          content: "Evento não encontrado neste servidor.",
          flags: MessageFlags.Ephemeral
        });
      }

      if (event.closed) {
        return interaction.reply({
          content: "Este evento já foi encerrado.",
          flags: MessageFlags.Ephemeral
        });
      }

      for (const cls of event.classes) {
        cls.users = (cls.users || []).filter(
          id => id !== interaction.user.id
        );
      }

      await saveData();

      await refreshEvent(event);

      return interaction.reply({
        content: "Você saiu do evento.",
        flags: MessageFlags.Ephemeral
      });
    }

    // EDITAR EVENTO (SOMENTE O CRIADOR)
    if (
      interaction.isButton() &&
      interaction.customId.startsWith("edit:")
    ) {
      const eventId = interaction.customId.split(":")[1];
      const event = guildEvents[eventId];

      if (!event) {
        return interaction.reply({
          content: "Evento não encontrado neste servidor.",
          flags: MessageFlags.Ephemeral
        });
      }

      if (event.closed) {
        return interaction.reply({
          content: "Este evento já foi encerrado e não pode ser editado.",
          flags: MessageFlags.Ephemeral
        });
      }

      if (interaction.user.id !== event.createdBy) {
        return interaction.reply({
          content: "Somente quem criou o evento pode editá-lo.",
          flags: MessageFlags.Ephemeral
        });
      }

      return interaction.showModal(
        buildModal(`event_modal:${eventId}`, guildId, event)
      );
    }

    // ENCERRAR EVENTO (SOMENTE O CRIADOR)
    if (
      interaction.isButton() &&
      interaction.customId.startsWith("close:")
    ) {
      const eventId = interaction.customId.split(":")[1];
      const event = guildEvents[eventId];

      if (!event) {
        return interaction.reply({
          content: "Evento não encontrado neste servidor.",
          flags: MessageFlags.Ephemeral
        });
      }

      if (interaction.user.id !== event.createdBy) {
        return interaction.reply({
          content: "Somente quem criou o evento pode encerrá-lo.",
          flags: MessageFlags.Ephemeral
        });
      }

      if (event.closed) {
        return interaction.reply({
          content: "Este evento já está encerrado.",
          flags: MessageFlags.Ephemeral
        });
      }

      event.closed = true;
      event.closedAt = new Date().toISOString();

      await saveData();

      await refreshEvent(event);

      return interaction.reply({
        content: "🔒 Evento encerrado com sucesso!",
        flags: MessageFlags.Ephemeral
      });
    }

    // CRIAR OU SALVAR EDIÇÃO DO EVENTO
    if (
      interaction.isModalSubmit() &&
      interaction.customId.startsWith("event_modal:")
    ) {
      const eventId = interaction.customId.split(":")[1];

      let title = interaction.fields
        .getTextInputValue("title")
        .trim();

      const date = interaction.fields
        .getTextInputValue("date")
        .trim();

      const time = interaction.fields
        .getTextInputValue("time")
        .trim();

      let description = interaction.fields
        .getTextInputValue("description")
        .trim();

      const rawClassesInput = interaction.fields
        .getTextInputValue("classes")
        .trim();

      if (!validDateTime(date, time)) {
        return interaction.reply({
          content: "Data ou horário inválido. Use DD/MM/AAAA e HH:MM.",
          flags: MessageFlags.Ephemeral
        });
      }

      // NOVO EVENTO
      if (eventId === "new") {
        if (!interaction.channel || !interaction.channel.isSendable()) {
          return interaction.reply({
            content: "Não consigo publicar eventos neste canal.",
            flags: MessageFlags.Ephemeral
          });
        }

        const { templateName, cleanDescription } = extractTemplateTag(description);
        description = cleanDescription;

        let classes;

        if (templateName) {
          const tpl = findTemplate(guildId, templateName);
          if (!tpl) {
            return interaction.reply({
              content: `Template "${templateName}" não encontrado neste servidor.`,
              flags: MessageFlags.Ephemeral
            });
          }

          if (!title && tpl.title) title = tpl.title;
          if (!description && tpl.description) description = tpl.description;

          classes = tpl.classes.map(c => ({
            emoji: c.emoji,
            name: c.name,
            limit: c.limit ?? null,
            users: []
          }));
        } else {
          try {
            classes = parseClasses(rawClassesInput, interaction.guild);
          } catch (error) {
            return interaction.reply({
              content: error.message,
              flags: MessageFlags.Ephemeral
            });
          }
        }

        const id = `${Date.now()}-${interaction.user.id}`;

        const event = {
          id,
          guildId,
          title,
          date,
          time,
          description,
          classes,
          createdBy: interaction.user.id,
          createdByName: interaction.user.username,
          createdAt: new Date().toISOString(),
          channelId: interaction.channelId,
          messageId: null,
          noticeSent: false,
          closed: false
        };

        const message = await interaction.channel.send({
          embeds: [makeEventEmbed(event)],
          components: makeEventComponents(event)
        });

        event.messageId = message.id;

        guildEvents[id] = event;

        await saveData();

        return interaction.reply({
          content: "Evento criado e publicado com sucesso!",
          flags: MessageFlags.Ephemeral
        });
      }

      // EDITAR EVENTO EXISTENTE (SOMENTE O CRIADOR)
      const event = guildEvents[eventId];

      if (!event) {
        return interaction.reply({
          content: "Evento não encontrado neste servidor.",
          flags: MessageFlags.Ephemeral
        });
      }

      if (interaction.user.id !== event.createdBy) {
        return interaction.reply({
          content: "Somente quem criou o evento pode editá-lo.",
          flags: MessageFlags.Ephemeral
        });
      }

      if (event.closed) {
        return interaction.reply({
          content: "Este evento já foi encerrado e não pode ser editado.",
          flags: MessageFlags.Ephemeral
        });
      }

      let classes;
      try {
        classes = parseClasses(rawClassesInput, interaction.guild);
      } catch (error) {
        return interaction.reply({
          content: error.message,
          flags: MessageFlags.Ephemeral
        });
      }

      const oldDate = event.date;
      const oldTime = event.time;
      const oldClasses = event.classes;

      classes = classes.map(newClass => {
        const old = oldClasses.find(
          c => c.name.toLowerCase() ===
               newClass.name.toLowerCase()
        );

        return {
          ...newClass,
          users: old ? (old.users || []) : []
        };
      });

      Object.assign(event, {
        title,
        date,
        time,
        description,
        classes
      });

      if (oldDate !== date || oldTime !== time) {
        event.noticeSent = false;
        delete event.noticeSentAt;
      }

      await saveData();

      await refreshEvent(event);

      return interaction.reply({
        content: "Evento atualizado!",
        flags: MessageFlags.Ephemeral
      });
    }

  } catch (error) {
    console.error(error);

    const message =
      "Ocorreu um erro ao processar. Confira os dados e tente novamente.";

    if (interaction.isRepliable()) {
      if (interaction.deferred || interaction.replied) {
        await interaction.followUp({
          content: message,
          flags: MessageFlags.Ephemeral
        }).catch(() => {});
      } else {
        await interaction.reply({
          content: message,
          flags: MessageFlags.Ephemeral
        }).catch(() => {});
      }
    }
  }
});

// SERVIDOR HTTP PARA O RENDER
const app = express();

app.get("/", (_req, res) => {
  res.send("Albion Contents Bot online.");
});

app.get("/health", (_req, res) => {
  res.status(200).send("ok");
});

app.listen(PORT, () => {
  console.log(`Servidor HTTP ativo na porta ${PORT}.`);
});

// INICIALIZAÇÃO DO BOT

// INICIALIZAÇÃO DO BOT

client.once("ready", async () => {
  console.log("=================================");
  console.log("✅ BOT CONECTADO AO DISCORD!");
  console.log(`🤖 Nome: ${client.user.tag}`);
  console.log(`🆔 ID: ${client.user.id}`);
  console.log("=================================");

  try {
    await registerCommands();
    console.log("✅ COMANDOS REGISTRADOS COM SUCESSO.");
  } catch (error) {
    console.error("❌ ERRO AO REGISTRAR COMANDOS:", error);
  }

  setInterval(() => {
    checkEventNotifications().catch(error => {
      console.error("❌ ERRO NAS NOTIFICAÇÕES:", error);
    });
  }, 30 * 1000);

  checkEventNotifications().catch(error => {
    console.error("❌ ERRO NAS NOTIFICAÇÕES:", error);
  });
});

// MONITORAMENTO DA CONEXÃO

client.on("error", error => {
  console.error("❌ ERRO DO DISCORD:", error);
});

client.on("shardError", error => {
  console.error("❌ ERRO WEBSOCKET:", error);
});

client.on("shardDisconnect", (event, id) => {
  console.error(
    "⚠️ DISCORD DESCONECTOU:",
    id,
    event.code,
    event.reason
  );
});

client.on("shardReconnecting", id => {
  console.log("🔄 TENTANDO RECONECTAR AO DISCORD:", id);
});

client.on("shardReady", id => {
  console.log("✅ CONEXÃO DO DISCORD ESTABELECIDA:", id);
});

client.on("warn", warning => {
  console.warn("⚠️ AVISO DISCORD:", warning);
});

// INICIALIZAÇÃO

async function start() {
  try {
    console.log("=================================");
    console.log("🔄 INICIANDO ALBION CONTENTS...");
    console.log("=================================");

    console.log("🔎 VERIFICANDO CONFIGURAÇÕES...");
    console.log("DISCORD_TOKEN configurado:", Boolean(TOKEN));
    console.log("CLIENT_ID configurado:", Boolean(CLIENT_ID));
    console.log("DATABASE_URL configurado:", Boolean(DATABASE_URL));
    console.log("Discord.js:", require("discord.js").version);

    if (!TOKEN) {
      throw new Error("DISCORD_TOKEN não configurado.");
    }

    if (!CLIENT_ID) {
      throw new Error("CLIENT_ID não configurado.");
    }

    if (!DATABASE_URL) {
      throw new Error("DATABASE_URL não configurado.");
    }

    console.log("🔄 CONECTANDO AO BANCO NEON...");
    await initDatabase();
    console.log("✅ BANCO NEON CONECTADO.");

    // TESTE DE ACESSO AO GATEWAY DO DISCORD

    console.log("🔎 TESTANDO ACESSO AO GATEWAY...");

    const controller = new AbortController();

    const gatewayTimeout = setTimeout(() => {
      controller.abort();
    }, 15000);

    try {
      const response = await fetch(
        "https://discord.com/api/v10/gateway",
        {
          signal: controller.signal
        }
      );

      console.log("🌐 RESPOSTA DO GATEWAY:", response.status);
      console.log("🌐 RESULTADO:", await response.text());

      if (!response.ok) {
        throw new Error(
          `Gateway respondeu com HTTP ${response.status}`
        );
      }

    } finally {
      clearTimeout(gatewayTimeout);
    }

    // CONEXÃO DO BOT

    console.log("🔄 TENTANDO CONECTAR AO DISCORD...");

    const loginTimeout = setTimeout(() => {
      console.error(
        "❌ A CONEXÃO COM O DISCORD NÃO FOI CONCLUÍDA EM 30 SEGUNDOS."
      );
      process.exit(1);
    }, 30000);

    try {
      await client.login(TOKEN);
      console.log("✅ LOGIN DO DISCORD CONCLUÍDO.");
    } finally {
      clearTimeout(loginTimeout);
    }

  } catch (error) {
    console.error("=================================");
    console.error("❌ FALHA AO INICIAR O ALBION CONTENTS");
    console.error("=================================");
    console.error(error);
    process.exit(1);
  }
}

start();
