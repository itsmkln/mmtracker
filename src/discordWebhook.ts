import { doc, getDoc } from 'firebase/firestore';
import { db } from './firebase';

export type Driver = 'Maciej' | 'Michał';

export type WebhookEvent = 'trip_added' | 'trip_undone' | 'manual_ping';

interface NotifyDiscordParams {
  event: WebhookEvent;
  nextDriver: Driver;
  tripsTodayCount: number;
  actorDriver?: Driver;
}

const DRIVER_COLORS: Record<Driver, number> = {
  Maciej: 0x007aff,
  Michał: 0xffcc00,
};

async function getDiscordWebhookUrl(): Promise<string | null> {
  try {
    const docSnap = await getDoc(doc(db, 'secrets', 'discord_webhook'));
    if (docSnap.exists()) {
      const value = docSnap.data().value;
      if (typeof value === 'string' && value.trim().length > 0) {
        return value.trim();
      }
    }
  } catch (err) {
    console.warn('Nie udało się odczytać secrets/discord_webhook z Firestore:', err);
  }

  const envUrl = import.meta.env.VITE_DISCORD_WEBHOOK_URL;
  if (typeof envUrl === 'string' && envUrl.trim().length > 0) {
    return envUrl.trim();
  }

  return null;
}

function buildDescription({ event, nextDriver, actorDriver }: NotifyDiscordParams): string {
  if (event === 'trip_added' && actorDriver) {
    return `🚗 Wyjazd zapisał: **${actorDriver}**\n➡️ Następny jedzie: **${nextDriver}**`;
  }
  if (event === 'trip_undone') {
    const undoneLabel = actorDriver ? ` (**${actorDriver}**)` : '';
    return `↩️ Cofnięto ostatni wyjazd${undoneLabel}\n➡️ Teraz kolej na: **${nextDriver}**`;
  }
  return `📢 Przypomnienie ze strony — teraz jedzie: **${nextDriver}**`;
}

export async function notifyDiscordTurn(params: NotifyDiscordParams): Promise<void> {
  const webhookUrl = await getDiscordWebhookUrl();
  if (!webhookUrl) {
    throw new Error('Brak skonfigurowanego webhooka (secrets/discord_webhook).');
  }

  const payload = {
    username: 'Drive Tracker',
    allowed_mentions: { parse: [] as string[] },
    embeds: [
      {
        title: `Teraz kolej na: ${params.nextDriver}`,
        description: buildDescription(params),
        color: DRIVER_COLORS[params.nextDriver],
        fields: [
          {
            name: 'Dzisiaj wyjazdów',
            value: `${params.tripsTodayCount} / 2`,
            inline: true,
          },
          {
            name: 'Następny kierowca',
            value: params.nextDriver,
            inline: true,
          },
        ],
        footer: {
          text: 'DRIVE TRACKER',
        },
        timestamp: new Date().toISOString(),
      },
    ],
  };

  const response = await fetch(webhookUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    throw new Error(`Discord zwrócił błąd HTTP ${response.status}.`);
  }
}
