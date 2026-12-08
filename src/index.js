
const {
  Client,
  GatewayIntentBits,
  REST,
  Routes,
  SlashCommandBuilder,
  MessageFlags
} = require("discord.js");

const express = require("express");
const dns = require("node:dns").promises;
const tls = require("node:tls");

const TOKEN = process.env.DISCORD_TOKEN;
const CLIENT_ID = process.env.CLIENT_ID;

const GUILD_IDS = (process.env.GUILD_ID || "")
  .split(",")
  .map(id => id.trim())
  .filter(Boolean);

const PORT = process.env.PORT || 10000;

console.log("================================");
console.log("ALBION CONTENTS - DIAGNÓSTICO");
console.log("Node:", process.version);
console.log("Discord.js:", require("discord.js").version);
console.log("Token configurado:", Boolean(TOKEN));
console.log("Client ID configurado:", Boolean(CLIENT_ID));
console.log("================================");

if (!TOKEN || !CLIENT_ID) {
  console.error("ERRO: Configure DISCORD_TOKEN e CLIENT_ID.");
  process.exit(1);
}

// SERVIDOR HTTP
const app = express();

app.get("/", (req, res) => {
  res.send("ALBION CONTENTS - SERVIDOR ATIVO");
});

app.get("/health", (req, res) => {
  res.status(200).send("OK");
});

app.listen(PORT, () => {
  console.log("SERVIDOR HTTP ATIVO:", PORT);
});

// TESTE DNS
async function testarDNS() {
  console.log("\n1 - TESTANDO DNS...");

  for (const host of ["discord.com", "gateway.discord.gg"]) {
    try {
      const resultado = await dns.lookup(host, { all: true });
      console.log("DNS OK:", host, resultado);
    } catch (erro) {
      console.error("ERRO DNS:", host, erro.code, erro.message);
    }
  }
}

// TESTE TLS
function testarTLS() {
  return new Promise(resolve => {
    console.log("\n2 - TESTANDO CONEXÃO TLS...");

    const socket = tls.connect({
      host: "gateway.discord.gg",
      port: 443,
      servername: "gateway.discord.gg",
      timeout: 12000
    });

    socket.once("secureConnect", () => {
      console.log("TLS CONECTADO!");
      console.log("CERTIFICADO AUTORIZADO:", socket.authorized);
      console.log("PROTOCOLO:", socket.getProtocol());
      socket.end();
      resolve();
    });

    socket.once("timeout", () => {
      console.error("ERRO TLS: TEMPO ESGOTADO");
      socket.destroy();
      resolve();
    });

    socket.once("error", erro => {
      console.error("ERRO TLS:", erro.code, erro.message);
      resolve();
    });
  });
}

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
  console.log("RECONECTANDO:", id);
});

client.on("shardDisconnect", (event, id) => {
  console.log("DESCONECTADO:", id);
  console.log("CÓDIGO:", event.code);
  console.log("MOTIVO:", event.reason);
});

client.on("shardError", erro => {
  console.error("ERRO WEBSOCKET:", erro);
});

client.on("error", erro => {
  console.error("ERRO DISCORD:", erro);
});

// COMANDO /TESTE
const commands = [
  new SlashCommandBuilder()
    .setName("teste")
    .setDescription("Testa o Albion Contents.")
    .toJSON()
];

// REGISTRAR COMANDOS
async function registrarComandos() {
  const rest = new REST({ version: "10" }).setToken(TOKEN);

  if (GUILD_IDS.length) {
    for (const guildId of GUILD_IDS) {
      await rest.put(
        Routes.applicationGuildCommands(CLIENT_ID, guildId),
        { body: commands }
      );
      console.log("COMANDO REGISTRADO:", guildId);
    }
  } else {
    await rest.put(
      Routes.applicationCommands(CLIENT_ID),
      { body: commands }
    );
    console.log("COMANDO REGISTRADO GLOBALMENTE");
  }
}

// BOT PRONTO
client.once("ready", async () => {
  console.log("================================");
  console.log("ALBION CONTENTS CONECTADO!");
  console.log("BOT:", client.user.tag);
  console.log("ID:", client.user.id);
  console.log("================================");

  try {
    await registrarComandos();
    console.log("COMANDO /TESTE DISPONÍVEL!");
  } catch (erro) {
    console.error("ERRO AO REGISTRAR COMANDO:", erro);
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

// INICIALIZAÇÃO
async function iniciar() {
  await testarDNS();
  await testarTLS();

  console.log("\n3 - SOLICITANDO LOGIN NO DISCORD...");

  const timeout = setTimeout(() => {
    console.error("TEMPO ESGOTADO: LOGIN NÃO CONCLUÍDO EM 120 SEGUNDOS.");
    process.exit(1);
  }, 120000);

  client.once("ready", () => clearTimeout(timeout));

  try {
    await client.login(TOKEN);
    console.log("LOGIN CONCLUÍDO!");
  } catch (erro) {
    clearTimeout(timeout);
    console.error("ERRO NO LOGIN:", erro);
    process.exit(1);
  }
}

iniciar();
