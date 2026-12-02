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

const APP_URL = 'https://itsmkln.github.io/mmtracker/';

function buildMessage({ event, nextDriver, actorDriver }: NotifyDiscordParams): string {
  const link = `[Apka](${APP_URL})`;
  if (event === 'trip_added' && actorDriver) {
    return `Pojechał ${actorDriver} · Następny: **${nextDriver}** · ${link}`;
  }
  if (event === 'trip_undone') {
    return `Cofnięto wyjazd · Następny: **${nextDriver}** · ${link}`;
  }
  return `Następny: **${nextDriver}** · ${link}`;
}

export async function notifyDiscordTurn(params: NotifyDiscordParams): Promise<void> {
  const webhookUrl = await getDiscordWebhookUrl();
  if (!webhookUrl) {
    throw new Error('Brak skonfigurowanego webhooka (secrets/discord_webhook).');
  }

  const payload = {
    username: 'Hokus Pokus',
    allowed_mentions: { parse: [] as string[] },
    embeds: [
      {
        description: buildMessage(params),
        color: DRIVER_COLORS[params.nextDriver],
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
