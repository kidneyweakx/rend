// Run one round of fediverse ingest now, instead of waiting up to 15 minutes
// for the cron.
//
//   bun run ingest                    # against a local `bun run dev`
//   API_URL=https://… bun run ingest  # not useful in prod — use
//                                     # `wrangler cron trigger --cron "*/15 * * * *"`
//
// Relies on `--test-scheduled`, which the dev script already passes; that flag
// is what exposes `/__scheduled` on the dev server.

const API_URL = process.env.API_URL ?? 'http://localhost:8787';

async function main(): Promise<void> {
  const response = await fetch(`${API_URL}/__scheduled?cron=${encodeURIComponent('*/15 * * * *')}`);

  if (!response.ok) {
    throw new Error(
      `ingest returned ${response.status} — is \`bun run dev\` up? ` +
        '(the dev script passes --test-scheduled, which is what exposes /__scheduled)'
    );
  }

  console.log(await response.text());
  console.log('Check the wrangler output for the "fediverse ingest:" line — it reports');
  console.log('how many posts came in and why any were skipped.');
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
