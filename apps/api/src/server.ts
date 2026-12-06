import { config } from './config';
import { createApp } from './app';
import { startMessageWorker } from './messages/service';

createApp().listen(config.port, config.host, () => console.log(`Phunziro API on http://${config.host}:${config.port}`));
startMessageWorker();
