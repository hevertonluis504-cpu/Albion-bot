
const {
  Client,
  GatewayIntentBits,
  REST,
  Routes,
  SlashCommandBuilder,
  MessageFlags
} = require("discord.js");

const express = require("express");

const TOKEN = process.env.DISCORD_TOKEN;
const CLIENT_ID = process.env.CLIENT_ID;
const PORT = process.env.PORT || 10000;

const GUILD_IDS = (process.env.GUILD_ID || "")
  .split(",")
  .map(id => id.trim())
  .filter(Boolean);

console.log("================================");
console.log("ALBION CONTENTS - DIAGNÓSTICO");
console.log("Node:", process.version);
console.log("Discord.js:", require("discord.js").version);
console.log("Token configurado:", Boolean(TOKEN));
console.log("Client ID configurado:", Boolean(CLIENT_ID));
console.log("================================");

if (!TOKEN || !CLIENT_ID) {
  console.error("Configure DISCORD_TOKEN e CLIENT_ID no Render.");
  process.exit(1);
}

// SERVIDOR HTTP
const app = express();

app.get("/", (req, res) => {
  res.status(200).send("ALBION CONTENTS - SERVIDOR ATIVO");
});

app.get("/health", (req, res) => {
  res.status(200).send("OK");
});

app.listen(PORT, () => {
  console.log("SERVIDOR HTTP ATIVO:", PORT);
});

// CLIENTE DISCORD
const client = new Client({
  intents: [GatewayIntentBits.Guilds]
});

// COMANDO DE TESTE
const commands = [
  new SlashCommandBuilder()
    .setName("teste")
    .setDescription("Testa o funcionamento do Albion Contents.")
    .toJSON()
];

// REGISTRAR COMANDOS
async function registrarComandos() {
  const rest = new REST({ version: "10" }).setToken(TOKEN);

  if (GUILD_IDS.length > 0) {
    for (const guildId of GUILD_IDS) {
      await rest.put(
        Routes.applicationGuildCommands(CLIENT_ID, guildId),
        { body: commands }
      );

      console.log("COMANDO /TESTE REGISTRADO:", guildId);
    }
  } else {
    await rest.put(
      Routes.applicationCommands(CLIENT_ID),
      { body: commands }
    );

    console.log("COMANDO /TESTE REGISTRADO GLOBALMENTE");
  }
}

// EVENTOS DO DISCORD
client.on("shardConnecting", id => {
  console.log("GATEWAY: INICIANDO CONEXÃO:", id);
});

client.on("shardReady", id => {
  console.log("GATEWAY: CONECTADO:", id);
});

client.on("shardReconnecting", id => {
  console.log("GATEWAY: RECONECTANDO:", id);
});

client.on("shardDisconnect", (event, id) => {
  console.log("GATEWAY: DESCONECTADO:", id);
  console.log("CÓDIGO:", event.code);
  console.log("MOTIVO:", event.reason);
});

client.on("shardError", error => {
  console.error("ERRO WEBSOCKET:", error);
});

client.on("error", error => {
  console.error("ERRO DISCORD:", error);
});

// BOT PRONTO
client.once("ready", async () => {
  console.log("================================");
  console.log("ALBION CONTENTS CONECTADO!");
  console.log("BOT:", client.user.tag);
  console.log("ID:", client.user.id);
  console.log("================================");

  try {
    await registrarComandos();
    console.log("/TESTE ESTÁ DISPONÍVEL!");
  } catch (error) {
    console.error("ERRO AO REGISTRAR COMANDOS:", error);
  }
});

// INTERAÇÃO
client.on("interactionCreate", async interaction => {
  if (!interaction.isChatInputCommand()) return;

  if (interaction.commandName === "teste") {
    await interaction.reply({
      content: "ALBION CONTENTS ESTÁ FUNCIONANDO! ✅",
      flags: MessageFlags.Ephemeral
    });
  }
});

// TESTAR ENDPOINT NECESSÁRIO PARA O LOGIN
async function testarGatewayAPI() {
  console.log("\nTESTANDO API /gateway/bot...");

  try {
    const resposta = await fetch(
      "https://discord.com/api/v10/gateway/bot",
      {
        headers: {
          Authorization: `Bot ${TOKEN}`,
          Accept: "application/json",
          "User-Agent": "AlbionContentsBot/1.0"
        },
        signal: AbortSignal.timeout(20000)
      }
    );

    const corpo = await resposta.text();

    console.log("STATUS GATEWAY API:", resposta.status);
    console.log(
      "CONTENT-TYPE:",
      resposta.headers.get("content-type")
    );

    if (resposta.status === 429) {
      console.error("DISCORD LIMITOU AS SOLICITAÇÕES.");
      console.error(
        "RETRY-AFTER:",
        resposta.headers.get("retry-after")
      );
      console.error("RESPOSTA:", corpo.slice(0, 500));
      return false;
    }

    if (!resposta.ok) {
      console.error("ERRO NA API:", corpo.slice(0, 500));
      return false;
    }

    try {
      const dados = JSON.parse(corpo);

      console.log("API GATEWAY RESPONDEU CORRETAMENTE.");
      console.log("URL DO GATEWAY RECEBIDA:", Boolean(dados.url));

      return Boolean(dados.url);
    } catch {
      console.error("RESPOSTA NÃO É JSON:", corpo.slice(0, 500));
      return false;
    }
  } catch (error) {
    console.error("FALHA NA API GATEWAY:", error.name, error.message);
    return false;
  }
}

// INICIAR
async function iniciar() {
  const apiDisponivel = await testarGatewayAPI();

  if (!apiDisponivel) {
    console.error("LOGIN NÃO INICIADO: API GATEWAY INDISPONÍVEL.");
    return;
  }

  console.log("\nSOLICITANDO LOGIN AO DISCORD...");

  const timeout = setTimeout(() => {
    console.error("TEMPO ESGOTADO: 120 SEGUNDOS SEM CONEXÃO.");
    process.exit(1);
  }, 120000);

  client.once("ready", () => {
    clearTimeout(timeout);
  });

  try {
    await client.login(TOKEN);
    console.log("PROMESSA DE LOGIN CONCLUÍDA.");
  } catch (error) {
    clearTimeout(timeout);
    console.error("ERRO AO FAZER LOGIN:", error);
    process.exit(1);
  }
}

iniciar();
