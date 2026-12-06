import { config } from './config';
import { createApp } from './app';
import { startMessageWorker } from './messages/service';

createApp().listen(config.port, config.host, () => console.log(`Centalis School API on http://${config.host}:${config.port}`));
startMessageWorker();
