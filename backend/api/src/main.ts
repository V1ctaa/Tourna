import { createApp } from './app.ts';
const { app } = await createApp();
const port = Number(process.env.PORT ?? 3000);
await app.listen(port);
console.log(`Global Arena API listening on :${port}`);
