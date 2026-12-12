/*!
 * Integration: a queue destroyed right after a send does not lose the message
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
import assert from 'node:assert/strict';
import { randomUUID as uuid } from 'node:crypto';
import { describe, it } from 'node:test';
import { Redis } from 'ioredis';
import { RedisQueue } from '../../src/index.js';
import { startSlowProxy } from './slowProxy.js';

process.setMaxListeners(100);

const HOST = process.env.REDIS_HOST || '127.0.0.1';
const PORT = +(process.env.REDIS_PORT || 6379);

const quiet = { log() {}, info() {}, warn() {}, error() {} };

const brokerReason = async (): Promise<string | undefined> => {
    const probe = new Redis({
        host: HOST,
        port: PORT,
        lazyConnect: true,
        connectTimeout: 1000,
        commandTimeout: 1000,
        retryStrategy: null,
    });

    let connectionError: unknown;
    probe.on('error', error => {
        connectionError = error;
    });

    try {
        await probe.connect();
        await probe.ping();

        return undefined;
    } catch (err) {
        return `redis at ${HOST}:${PORT} is not reachable: ${String(connectionError || err)}`;
    } finally {
        probe.disconnect();
    }
};

const skip = await brokerReason();

describe('a queue destroyed right after a send', { skip }, () => {
    it('has the broker hold the message before its writer is closed', async () => {
        const prefix = `imq-flush-${uuid()}`;
        const name = uuid();
        const to = uuid();
        const direct = new Redis({ host: HOST, port: PORT });

        // takes the watcher lock first, so the queue under test is not the
        // owner: an owner releases the lock on its writer while destroying,
        // and that command, queued behind the send, would hide the loss
        const owner = new RedisQueue(name, {
            host: HOST,
            port: PORT,
            prefix,
            logger: quiet,
        });

        await owner.start();

        const proxy = await startSlowProxy(HOST, PORT);
        const queue = new RedisQueue(name, {
            host: '127.0.0.1',
            port: proxy.port,
            prefix,
            logger: quiet,
        });

        try {
            await queue.start();
            // a graceful drain stops reading first, then answers what it
            // holds, then destroys: stop() then waits on nothing
            await queue.stop();
            // several MB: more than the sockets on either side hold, so part
            // of it is still in this process when send() resolves
            await queue.send(to, { answer: 'x'.repeat(8 * 1024 * 1024) });
            await queue.destroy();
            await proxy.close();

            assert.equal(
                await direct.llen(`${prefix}:${to}`),
                1,
                'the message was lost with the connection',
            );
        } finally {
            await proxy.close().catch(() => undefined);
            await owner.destroy();
            await direct.del(`${prefix}:${to}`);
            direct.disconnect();
        }
    });
});
