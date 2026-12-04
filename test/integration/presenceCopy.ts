/*!
 * IMQ integration tests: what a removed server already delivered
 *
 * I'm Queue Software Project
 * Copyright (C) 2025  imqueue.com <support@imqueue.com>
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 *
 * If you want to use this code in a closed source (commercial) project, you can
 * purchase a proprietary commercial license. Please contact us at
 * <support@imqueue.com> to get commercial licensing options.
 */
import { RedisQueue as ThisRedisQueue } from '../../src/index.js';

/**
 * One process of a fleet for the watcher presence test. Arguments: mode,
 * prefix, port, `hang` to hold every message it gets for ever, and a queue name. Prints
 * `READY`, `OWNER`/`NOT_OWNER` on every change, and `GOT <n>` per message.
 */
const [mode, prefix, port, hang, name] = process.argv.slice(2);
const RedisQueue: typeof ThisRedisQueue =
    mode === 'old' && process.env.PRESENCE_OLD_CORE
        ? (await import(process.env.PRESENCE_OLD_CORE)).RedisQueue
        : ThisRedisQueue;
const quiet = { log() {}, info() {}, warn() {}, error() {} };
const queue: any = new RedisQueue(name || 'PresenceFleet', {
    logger: quiet,
    prefix,
    port: Number(port),
    safeDelivery: true,
    safeDeliveryTtl: 60000,
    watcherCheckDelay: Number(process.env.PRESENCE_DELAY) || 500,
    handleSignals: false,
    ...(mode === 'old' ? {} : { watcherPresence: mode as 'clients' | 'key' }),
});

const say = (line: string) => process.stdout.write(`${line}\n`);

queue.on('message', (message: any) => {
    say(`GOT ${message.n}`);

    return hang === 'hang' ? new Promise(() => undefined) : undefined;
});

await queue.start();
say('READY');

let owner = false;

setInterval(() => {
    if (queue.watchOwner !== owner) {
        owner = queue.watchOwner;
        say(owner ? 'OWNER' : 'NOT_OWNER');
    }
}, 50);
