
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
console.log("INICIANDO ALBION CONTENTS");
console.log("Discord.js:", require("discord.js").version);
console.log("Token configurado:", Boolean(TOKEN));
console.log("Client ID configurado:", Boolean(CLIENT_ID));
console.log("================================");

if (!TOKEN || !CLIENT_ID) {
  console.error("ERRO: Configure DISCORD_TOKEN e CLIENT_ID no Render.");
  process.exit(1);
}

// SERVIDOR HTTP DO RENDER
const app = express();

app.get("/", (req, res) => {
  res.status(200).send("ALBION CONTENTS - SERVIDOR ATIVO");
});

app.get("/health", (req, res) => {
  res.status(200).send("OK");
});

app.listen(PORT, () => {
  console.log(`Servidor HTTP ativo na porta ${PORT}`);
});

// TESTE DIRETO DA API DO DISCORD
async function testarToken() {
  try {
    console.log("TESTANDO TOKEN NA API DO DISCORD...");

    const resposta = await fetch(
      "https://discord.com/api/v10/users/@me",
      {
        headers: {
          Authorization: `Bot ${TOKEN}`
        },
        signal: AbortSignal.timeout(15000)
      }
    );

    const dados = await resposta.json();

    console.log("STATUS DA API:", resposta.status);

    if (resposta.ok) {
      console.log("TOKEN ACEITO!");
      console.log("NOME DO BOT:", dados.username);
      console.log("ID DO BOT:", dados.id);
    } else {
      console.error("TOKEN/API RETORNOU ERRO:", dados);
    }
  } catch (erro) {
    console.error("FALHA AO TESTAR API:", erro.message);
  }
}

// CRIAR CLIENTE DISCORD
const client = new Client({
  intents: [GatewayIntentBits.Guilds]
});

// MONITORAMENTO DA CONEXÃO
client.on("error", error => {
  console.error("ERRO CLIENT:", error);
});

client.on("shardError", error => {
  console.error("ERRO WEBSOCKET:", error);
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

// COMANDO /TESTE
const commands = [
  new SlashCommandBuilder()
    .setName("teste")
    .setDescription("Testa o funcionamento do Albion Contents.")
    .toJSON()
];

// REGISTRAR COMANDO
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

// BOT CONECTADO
client.once("ready", async () => {
  console.log("================================");
  console.log("BOT CONECTADO AO DISCORD!");
  console.log("NOME:", client.user.tag);
  console.log("ID:", client.user.id);
  console.log("================================");

  try {
    await registrarComandos();
    console.log("COMANDO /TESTE DISPONÍVEL!");
  } catch (erro) {
    console.error("ERRO AO REGISTRAR COMANDO:", erro);
  }
});

// INTERAÇÃO DO COMANDO
client.on("interactionCreate", async interaction => {
  if (!interaction.isChatInputCommand()) return;

  if (interaction.commandName === "teste") {
    await interaction.reply({
      content: "ALBION CONTENTS ESTÁ FUNCIONANDO! ✅",
      flags: MessageFlags.Ephemeral
    });
  }
});

// INICIAR
async function iniciar() {
  await testarToken();

  console.log("SOLICITANDO CONEXÃO COM DISCORD...");

  const timeout = setTimeout(() => {
    console.error("ERRO: O DISCORD NÃO CONECTOU EM 90 SEGUNDOS.");
    process.exit(1);
  }, 90000);

  client.once("ready", () => clearTimeout(timeout));

  client.login(TOKEN)
    .then(() => {
      console.log("LOGIN INICIADO COM SUCESSO.");
    })
    .catch(erro => {
      console.error("ERRO AO FAZER LOGIN:", erro);
    });
}

iniciar();
