const DEFAULT_DISCORD_PUBLIC_KEY = 'f3594f22d5deefebec9d01172938a54fdcf2f72bdbe92b5342e0b74f85a62466';
const DEFAULT_FIREBASE_PROJECT_ID = 'mcd-gym';
const DAILY_TRIP_LIMIT = 2;
const UNDO_WINDOW_HOURS = 12;

const DRIVER_COLORS = {
  Maciej: 0x007aff,
  Michał: 0xffcc00,
};

const COMMAND_DRIVERS = {
  kln: 'Maciej',
  ngn: 'Michał',
};

const WARSAW_DAY_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Warsaw',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const WARSAW_TIME_FMT = new Intl.DateTimeFormat('pl-PL', {
  timeZone: 'Europe/Warsaw',
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

function hexToUint8Array(hex) {
  if (!hex || hex.length % 2 !== 0) return new Uint8Array(0);
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    const byte = Number.parseInt(hex.slice(i, i + 2), 16);
    if (Number.isNaN(byte)) return new Uint8Array(0);
    bytes[i / 2] = byte;
  }
  return bytes;
}

async function importEd25519PublicKey(publicKeyBytes) {
  try {
    return await crypto.subtle.importKey(
      'raw',
      publicKeyBytes,
      { name: 'Ed25519' },
      false,
      ['verify'],
    );
  } catch {
    return await crypto.subtle.importKey(
      'raw',
      publicKeyBytes,
      { name: 'NODE-ED25519', namedCurve: 'NODE-ED25519' },
      false,
      ['verify'],
    );
  }
}

export async function verifyDiscordSignature(request, publicKeyHex) {
  const signature = request.headers.get('X-Signature-Ed25519');
  const timestamp = request.headers.get('X-Signature-Timestamp');
  if (!signature || !timestamp || !publicKeyHex) return false;

  const rawBody = await request.arrayBuffer();
  const publicKeyBytes = hexToUint8Array(publicKeyHex.trim());
  const signatureBytes = hexToUint8Array(signature.trim());
  if (publicKeyBytes.length !== 32 || signatureBytes.length !== 64) return false;

  try {
    const key = await importEd25519PublicKey(publicKeyBytes);
    const timestampBytes = new TextEncoder().encode(timestamp);
    const message = new Uint8Array(timestampBytes.length + rawBody.byteLength);
    message.set(timestampBytes, 0);
    message.set(new Uint8Array(rawBody), timestampBytes.length);

    return await crypto.subtle.verify(
      { name: key.algorithm.name },
      key,
      signatureBytes,
      message,
    );
  } catch (err) {
    console.error('Signature verification failed:', err);
    return false;
  }
}

function getWarsawDayKey(isoOrDate) {
  return WARSAW_DAY_FMT.format(new Date(isoOrDate));
}

function getNextDriver(trips) {
  if (trips.length === 0) return 'Maciej';
  return trips[0].driver === 'Maciej' ? 'Michał' : 'Maciej';
}

function firestoreBaseUrl(env) {
  const projectId = env.FIREBASE_PROJECT_ID || DEFAULT_FIREBASE_PROJECT_ID;
  return `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`;
}

async function fetchRecentTrips(env, limit = 20) {
  const res = await fetch(`${firestoreBaseUrl(env)}:runQuery`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: 'trips' }],
        orderBy: [{ field: { fieldPath: 'created_at' }, direction: 'DESCENDING' }],
        limit,
      },
    }),
  });

  if (!res.ok) {
    throw new Error(`Firestore read failed (${res.status})`);
  }

  const rows = await res.json();
  if (!Array.isArray(rows)) return [];

  return rows
    .filter((row) => row.document?.fields?.driver?.stringValue && row.document?.fields?.created_at?.stringValue)
    .map((row) => ({
      name: row.document.name,
      id: row.document.name.split('/').pop(),
      driver: row.document.fields.driver.stringValue,
      created_at: row.document.fields.created_at.stringValue,
    }));
}

async function createTrip(env, driver, actorLabel) {
  const createdAt = new Date().toISOString();
  const baseUrl = firestoreBaseUrl(env);

  const tripRes = await fetch(`${baseUrl}/trips`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fields: {
        driver: { stringValue: driver },
        created_at: { stringValue: createdAt },
      },
    }),
  });

  if (!tripRes.ok) {
    throw new Error(`Firestore write failed (${tripRes.status})`);
  }

  await fetch(`${baseUrl}/activity_log`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fields: {
        event_type: { stringValue: `trip_added_${driver.toLowerCase()}` },
        user_agent: { stringValue: `Discord Bot (${actorLabel})` },
        created_at: { stringValue: createdAt },
      },
    }),
  }).catch(() => {});

  return { driver, created_at: createdAt };
}

async function deleteTripByName(env, documentName) {
  const res = await fetch(`https://firestore.googleapis.com/v1/${documentName}`, {
    method: 'DELETE',
  });
  if (!res.ok) {
    throw new Error(`Firestore delete failed (${res.status})`);
  }
}

async function resolveWebhookUrl(env) {
  if (env.DISCORD_WEBHOOK_URL && env.DISCORD_WEBHOOK_URL.trim().length > 0) {
    return env.DISCORD_WEBHOOK_URL.trim();
  }

  try {
    const res = await fetch(`${firestoreBaseUrl(env)}/secrets/discord_webhook`);
    if (!res.ok) return null;
    const doc = await res.json();
    const val = doc.fields?.value?.stringValue;
    return typeof val === 'string' && val.trim().length > 0 ? val.trim() : null;
  } catch {
    return null;
  }
}

async function notifyKtojedzieIfDifferentChannel(env, interactionChannelId, embed) {
  const webhookUrl = await resolveWebhookUrl(env);
  if (!webhookUrl) return;

  try {
    const infoRes = await fetch(webhookUrl);
    if (infoRes.ok) {
      const info = await infoRes.json();
      if (info.channel_id && info.channel_id === interactionChannelId) {
        return;
      }
    }

    await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'Drive Tracker',
        allowed_mentions: { parse: [] },
        embeds: [embed],
      }),
    });
  } catch (err) {
    console.warn('Webhook relay warning:', err);
  }
}

function buildEmbed({ title, description, nextDriver, tripsTodayCount, extraFields = [] }) {
  return {
    title,
    description,
    color: DRIVER_COLORS[nextDriver] ?? 0x007aff,
    fields: [
      { name: 'Dzisiaj wyjazdów', value: `${tripsTodayCount} / ${DAILY_TRIP_LIMIT}`, inline: true },
      { name: 'Następny kierowca', value: nextDriver, inline: true },
      ...extraFields,
    ],
    footer: { text: 'DRIVE TRACKER' },
    timestamp: new Date().toISOString(),
  };
}

function isUserAllowed(interaction, env) {
  if (!env.ALLOWED_USER_IDS || env.ALLOWED_USER_IDS.trim().length === 0) {
    return true;
  }
  const userId = interaction.member?.user?.id || interaction.user?.id || '';
  const allowed = env.ALLOWED_USER_IDS.split(',').map((id) => id.trim()).filter(Boolean);
  return allowed.includes(userId);
}

async function editOriginalResponse(interaction, payload) {
  const url = `https://discord.com/api/v10/webhooks/${interaction.application_id}/${interaction.token}/messages/@original`;
  try {
    const res = await fetch(url, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        allowed_mentions: { parse: [] },
        ...payload,
      }),
    });

    if (!res.ok) {
      console.error('Failed to edit Discord interaction response:', res.status, await res.text());
    }
  } catch (err) {
    console.error('Failed to reach Discord interaction webhook:', err);
  }
}

async function handleSlashCommand(interaction, env) {
  const commandName = interaction.data?.name;
  const actorName = interaction.member?.nick || interaction.member?.user?.global_name || interaction.member?.user?.username || interaction.user?.username || 'Discord';

  try {
    if (commandName !== 'ktojedzie' && !isUserAllowed(interaction, env)) {
      await editOriginalResponse(interaction, {
        content: '⛔ Brak uprawnień do zapisywania lub cofania wyjazdów.',
      });
      return;
    }

    const trips = await fetchRecentTrips(env, 20);
    const todayKey = getWarsawDayKey(new Date());
    const tripsToday = trips.filter((t) => getWarsawDayKey(t.created_at) === todayKey);

    if (commandName in COMMAND_DRIVERS) {
      const driver = COMMAND_DRIVERS[commandName];
      if (tripsToday.length >= DAILY_TRIP_LIMIT) {
        const nextDriver = getNextDriver(trips);
        await editOriginalResponse(interaction, {
          embeds: [
            buildEmbed({
              title: 'Osiągnięto limit wyjazdów na dziś',
              description: `Zrobiliście już oba wyjazdy dzisiaj.\n➡️ Następnym razem jedzie: **${nextDriver}**`,
              nextDriver,
              tripsTodayCount: tripsToday.length,
            }),
          ],
        });
        return;
      }

      await createTrip(env, driver, actorName);
      const nextDriver = driver === 'Maciej' ? 'Michał' : 'Maciej';
      const embed = buildEmbed({
        title: `Teraz kolej na: ${nextDriver}`,
        description: `🚗 Wyjazd zapisał: **${driver}** (komenda \`/${commandName}\`)\n➡️ Następny jedzie: **${nextDriver}**`,
        nextDriver,
        tripsTodayCount: tripsToday.length + 1,
      });

      await editOriginalResponse(interaction, { embeds: [embed] });
      await notifyKtojedzieIfDifferentChannel(env, interaction.channel_id, embed);
      return;
    }

    if (commandName === 'cofnij') {
      if (trips.length === 0) {
        await editOriginalResponse(interaction, { content: 'Brak wyjazdów do cofnięcia.' });
        return;
      }

      const latest = trips[0];
      const diffHours = (Date.now() - new Date(latest.created_at).getTime()) / (1000 * 60 * 60);
      if (diffHours > UNDO_WINDOW_HOURS) {
        await editOriginalResponse(interaction, {
          content: `⏳ Ostatni wyjazd (**${latest.driver}**) jest starszy niż ${UNDO_WINDOW_HOURS} godzin i nie można go cofnąć.`,
        });
        return;
      }

      await deleteTripByName(env, latest.name);
      const remaining = trips.slice(1);
      const nextDriver = getNextDriver(remaining);
      const remainingTodayCount = remaining.filter((t) => getWarsawDayKey(t.created_at) === todayKey).length;

      const embed = buildEmbed({
        title: `Teraz kolej na: ${nextDriver}`,
        description: `↩️ Cofnięto ostatni wyjazd (**${latest.driver}**)\n➡️ Teraz kolej na: **${nextDriver}**`,
        nextDriver,
        tripsTodayCount: remainingTodayCount,
      });

      await editOriginalResponse(interaction, { embeds: [embed] });
      await notifyKtojedzieIfDifferentChannel(env, interaction.channel_id, embed);
      return;
    }

    if (commandName === 'ktojedzie') {
      const nextDriver = getNextDriver(trips);
      const historyLines = trips.slice(0, 5).map((t) => `• **${t.driver}** — ${WARSAW_TIME_FMT.format(new Date(t.created_at))}`);
      const embed = buildEmbed({
        title: `Teraz kolej na: ${nextDriver}`,
        description: `📢 Aktualnie jedzie: **${nextDriver}**`,
        nextDriver,
        tripsTodayCount: tripsToday.length,
        extraFields: historyLines.length > 0
          ? [{ name: 'Ostatnie wyjazdy', value: historyLines.join('\n'), inline: false }]
          : [],
      });

      await editOriginalResponse(interaction, { embeds: [embed] });
      return;
    }

    await editOriginalResponse(interaction, { content: `Nieznana komenda: \`/${commandName}\`` });
  } catch (err) {
    console.error('Slash command failed:', err);
    const msg = err instanceof Error ? err.message : 'Nieznany błąd';
    await editOriginalResponse(interaction, {
      content: `❌ Wystąpił błąd podczas obsługi komendy: ${msg}`,
    });
  }
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === 'GET') {
      return new Response('Drive Tracker Discord Bot Worker is running.', { status: 200 });
    }

    if (request.method !== 'POST') {
      return new Response('Method not allowed', { status: 405 });
    }

    const publicKey = env.DISCORD_PUBLIC_KEY || DEFAULT_DISCORD_PUBLIC_KEY;
    const isValid = await verifyDiscordSignature(request.clone(), publicKey);
    if (!isValid) {
      return new Response('Invalid request signature', { status: 401 });
    }

    const interaction = await request.json();

    if (interaction.type === 1) {
      return Response.json({ type: 1 });
    }

    if (interaction.type === 2) {
      ctx.waitUntil(handleSlashCommand(interaction, env));
      return Response.json({ type: 5 });
    }

    return Response.json({
      type: 4,
      data: { content: 'Nieobsługiwany typ interakcji.', flags: 64 },
    });
  },
};
