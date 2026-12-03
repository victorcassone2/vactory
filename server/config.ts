import { homedir } from 'node:os';
import { join } from 'node:path';

export const HOST = '127.0.0.1';
export const PORT = Number(process.env.FACTORY_PORT || 4317);
export const FACTORY_HOME = process.env.FACTORY_HOME || join(homedir(), '.factory');
export const EVENTS_DIR = join(FACTORY_HOME, 'events');
export const IS_DEV = process.env.NODE_ENV !== 'production';
