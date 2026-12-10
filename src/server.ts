import { createApp } from './app';

const { app } = createApp();
const port = Number(process.env.PORT) || 3000;
app.listen(port, () => console.log(`wallet service listening on :${port}`));
