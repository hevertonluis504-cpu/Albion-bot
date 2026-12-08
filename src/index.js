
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

const GUILD_IDS = (process.env.GUILD_ID || "")
  .split(",")
  .map(id => id.trim())
  .filter(Boolean);

const PORT = process.env.PORT || 10000;

console.log("================================");
console.log("ALBION CONTENTS - TESTE DE CONEXÃO");
console.log("Discord.js:", require("discord.js").version);
console.log("Token configurado:", Boolean(TOKEN));
console.log("Client ID configurado:", Boolean(CLIENT_ID));
console.log("================================");

if (!TOKEN || !CLIENT_ID) {
  console.error("ERRO: Configure DISCORD_TOKEN e CLIENT_ID.");
  process.exit(1);
}

// SERVIDOR DO RENDER
const app = express();

app.get("/", (req, res) => {
  res.status(200).send("ALBION CONTENTS - SERVIDOR ATIVO");
});

app.get("/health", (req, res) => {
  res.status(200).send("OK");
});

app.listen(PORT, () => {
  console.log("SERVIDOR HTTP ATIVO NA PORTA:", PORT);
});

// CLIENTE DISCORD
const client = new Client({
  intents: [GatewayIntentBits.Guilds]
});

// EVENTOS DE CONEXÃO
client.on("shardConnecting", id => {
  console.log("CONECTANDO AO GATEWAY:", id);
});

client.on("shardReady", id => {
  console.log("WEBSOCKET CONECTADO:", id);
});

client.on("shardReconnecting", id => {
  console.log("TENTANDO RECONECTAR:", id);
});

client.on("shardDisconnect", (event, id) => {
  console.log("DESCONECTADO:", id);
  console.log("CÓDIGO:", event.code);
  console.log("MOTIVO:", event.reason);
});

client.on("shardError", error => {
  console.error("ERRO WEBSOCKET:", error);
});

client.on("error", error => {
  console.error("ERRO DISCORD:", error);
});

// COMANDO DE TESTE
const commands = [
  new SlashCommandBuilder()
    .setName("teste")
    .setDescription("Testa o Albion Contents.")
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

// QUANDO CONECTAR
client.once("ready", async () => {
  console.log("================================");
  console.log("ALBION CONTENTS CONECTADO!");
  console.log("BOT:", client.user.tag);
  console.log("ID:", client.user.id);
  console.log("================================");

  try {
    await registrarComandos();
    console.log("COMANDO /TESTE DISPONÍVEL!");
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

// INICIAR BOT
async function iniciar() {
  console.log("SOLICITANDO CONEXÃO AO GATEWAY DO DISCORD...");

  const timeout = setTimeout(() => {
    console.error("TEMPO ESGOTADO: DISCORD NÃO CONECTOU EM 120 SEGUNDOS.");
    process.exit(1);
  }, 120000);

  client.once("ready", () => {
    clearTimeout(timeout);
  });

  try {
    await client.login(TOKEN);
    console.log("LOGIN CONCLUÍDO!");
  } catch (error) {
    clearTimeout(timeout);
    console.error("FALHA NO LOGIN:", error);
    process.exit(1);
  }
}

iniciar();

