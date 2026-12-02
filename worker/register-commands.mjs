const appId = process.env.DISCORD_APPLICATION_ID || '1240036311910322206';
const guildId = process.env.DISCORD_GUILD_ID || '1240038436271030392';
const botToken = process.env.DISCORD_BOT_TOKEN;

if (!botToken) {
  console.error('Brak DISCORD_BOT_TOKEN w zmiennych środowiskowych.');
  process.exit(1);
}

const commands = [
  {
    name: 'kln',
    description: 'Zapisz wyjazd: jedzie Maciej',
    type: 1,
  },
  {
    name: 'ngn',
    description: 'Zapisz wyjazd: jedzie Michał',
    type: 1,
  },
  {
    name: 'ktojedzie',
    description: 'Sprawdź czyja jest teraz kolej',
    type: 1,
  },
  {
    name: 'cofnij',
    description: 'Cofnij ostatni wyjazd (do 12h)',
    type: 1,
  },
];

const res = await fetch(
  `https://discord.com/api/v10/applications/${appId}/guilds/${guildId}/commands`,
  {
    method: 'PUT',
    headers: {
      Authorization: `Bot ${botToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(commands),
  },
);

const body = await res.text();
if (!res.ok) {
  console.error('Rejestracja komend nie powiodła się:', res.status, body);
  process.exit(1);
}

const registered = JSON.parse(body);
console.log('Zarejestrowano komendy na serwerze:', registered.map((c) => `/${c.name}`).join(', '));
