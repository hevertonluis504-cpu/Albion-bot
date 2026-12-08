
const {
  Client,
  GatewayIntentBits,
  REST,
  Routes,
  SlashCommandBuilder,
  MessageFlags
} = require("discord.js");

const express = require("express");

// CONFIGURAÇÕES
const TOKEN = process.env.DISCORD_TOKEN;
const CLIENT_ID = process.env.CLIENT_ID;
const GUILD_IDS = (process.env.GUILD_ID || "")
  .split(",")
  .map(id => id.trim())
  .filter(Boolean);

const PORT = process.env.PORT || 10000;

// VERIFICAR TOKEN
if (!TOKEN || !CLIENT_ID) {
  console.error("ERRO: Configure DISCORD_TOKEN e CLIENT_ID no Render.");
  process.exit(1);
}

// CRIAR CLIENTE DISCORD
const client = new Client({
  intents: [GatewayIntentBits.Guilds]
});
client.on("error", error => {
  console.error("ERRO CLIENT:", error);
});

client.on("shardError", error => {
  console.error("ERRO WEBSOCKET:", error);
});

client.on("shardDisconnect", (event, id) => {
  console.log("DESCONECTADO:", id);
  console.log("CÓDIGO:", event.code);
  console.log("MOTIVO:", event.reason);
});

client.on("shardReconnecting", id => {
  console.log("TENTANDO RECONECTAR:", id);
});

client.on("shardReady", id => {
  console.log("WEBSOCKET CONECTADO:", id);
});
// SERVIDOR HTTP PARA O RENDER
const app = express();

app.get("/", (req, res) => {
  res.send("ALBION CONTENTS - BOT ONLINE");
});

app.get("/health", (req, res) => {
  res.status(200).send("OK");
});

app.listen(PORT, () => {
  console.log(`Servidor HTTP ativo na porta ${PORT}`);
});

// COMANDO /TESTE
const commands = [
  new SlashCommandBuilder()
    .setName("teste")
    .setDescription("Testa se o bot está funcionando.")
    .toJSON()
];

// REGISTRAR COMANDO
async function registerCommands() {
  const rest = new REST({ version: "10" }).setToken(TOKEN);

  if (GUILD_IDS.length > 0) {
    for (const guildId of GUILD_IDS) {
      await rest.put(
        Routes.applicationGuildCommands(CLIENT_ID, guildId),
        { body: commands }
      );

      console.log(`Comando /teste registrado no servidor ${guildId}`);
    }
  } else {
    await rest.put(
      Routes.applicationCommands(CLIENT_ID),
      { body: commands }
    );

    console.log("Comando /teste registrado globalmente.");
  }
}

// QUANDO CONECTAR AO DISCORD
client.once("ready", async () => {
  console.log("================================");
  console.log("BOT CONECTADO AO DISCORD!");
  console.log("Nome:", client.user.tag);
  console.log("ID:", client.user.id);
  console.log("================================");

  try {
    await registerCommands();
    console.log("Comando /teste disponível!");
  } catch (error) {
    console.error("Erro ao registrar comando:", error.message);
  }
});

// TESTAR COMANDO
client.on("interactionCreate", async interaction => {
  if (!interaction.isChatInputCommand()) return;

  if (interaction.commandName === "teste") {
    await interaction.reply({
      content: "ALBION CONTENTS ESTÁ FUNCIONANDO! ✅",
      flags: MessageFlags.Ephemeral
    });
  }
});

// MONITORAMENTO
client.on("error", error => {
  console.error("ERRO DISCORD:", error.message);
});

client.on("shardError", error => {
  console.error("ERRO WEBSOCKET:", error.message);
});

client.on("shardDisconnect", (event, id) => {
  console.error(
    "DISCORD DESCONECTOU:",
    id,
    event.code,
    event.reason
  );
});

client.on("shardReady", id => {
  console.log("WEBSOCKET CONECTADO:", id);
});

client.on("shardReconnecting", id => {
  console.log("TENTANDO RECONECTAR:", id);
});

// INICIAR BOT
async function start() {
  try {
    console.log("================================");
    console.log("INICIANDO ALBION CONTENTS...");
    console.log("Discord.js:", require("discord.js").version);
    console.log("Token configurado:", Boolean(TOKEN));
    console.log("Client ID configurado:", Boolean(CLIENT_ID));
    console.log("================================");

    const timeout = setTimeout(() => {
      console.error("ERRO: Discord não conectou em 90 segundos.");
      process.exit(1);
    }, 90000);

    client.once("ready", () => {
      clearTimeout(timeout);
    });

   console.log("1 - Antes do login");

client.login(TOKEN)
  .then(() => {
    console.log("2 - Login iniciado com sucesso");
  })
  .catch(error => {
    console.error("ERRO NO LOGIN:", error);
  });

console.log("3 - Depois de solicitar o login");

    console.log("Login solicitado ao Discord.");

  } catch (error) {
    console.error("FALHA AO INICIAR:", error);
    process.exit(1);
  }
}

start();
