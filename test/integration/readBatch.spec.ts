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
import assert from 'node:assert/strict';
import { randomUUID as uuid } from 'node:crypto';
import { describe, it } from 'node:test';
import { Redis } from 'ioredis';
import { RedisQueue } from '../../src/index.js';

const HOST = process.env.REDIS_HOST || '127.0.0.1';
const PORT = +(process.env.REDIS_PORT || 6379);

const quiet = { log() {}, info() {}, warn() {}, error() {} };

/** Why the suite cannot run, or nothing: Redis 7 or later is needed. */
const brokerReason = async (): Promise<string | undefined> => {
    const probe = new Redis({
        host: HOST,
        port: PORT,
        lazyConnect: true,
        connectTimeout: 1000,
        commandTimeout: 1000,
        retryStrategy: null,
    });

    probe.on('error', () => undefined);

    try {
        await probe.connect();

        const info = await probe.info('server');
        const major = Number(/redis_version:(\d+)/.exec(info)?.[1]);

        return major >= 7
            ? undefined
            : `redis at ${HOST}:${PORT} is older than 7.0`;
    } catch (err) {
        return `redis at ${HOST}:${PORT} is not reachable: ${String(err)}`;
    } finally {
        probe.disconnect();
    }
};

const skip = await brokerReason();
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** A started queue on the broker whose listener collects what it reads. */
const started = async (prefix: string, readBatchSize?: number) => {
    const queue = new RedisQueue(`Batch${uuid()}`, {
        logger: quiet,
        prefix,
        host: HOST,
        port: PORT,
        readBatchSize,
    });
    const got: number[] = [];

    queue.on('message', (message: any) => got.push(message.n));
    await queue.start();

    return { queue, got };
};

describe('reading in batches from a real broker', { skip }, () => {
    for (const size of [undefined, 8]) {
        it(`delivers every message once, in order, at ${size ?? 'unset'}`, async () => {
            const prefix = `test-${uuid()}`;
            const { queue, got } = await started(prefix, size);
            const sender = new RedisQueue(`Sender${uuid()}`, {
                logger: quiet,
                prefix,
                host: HOST,
                port: PORT,
            });

            try {
                await sender.start();
                await Promise.all(
                    Array.from({ length: 500 }, (_, n) =>
                        sender.send(queue.name, { n }),
                    ),
                );

                const deadline = Date.now() + 5000;

                while (got.length < 500 && Date.now() < deadline) {
                    await wait(20);
                }

                assert.deepEqual(
                    got,
                    Array.from({ length: 500 }, (_, n) => n),
                );
            } finally {
                await sender.destroy();
                await queue.destroy();
            }
        });
    }

    it('leaves what it did not take on the queue when stopped', async () => {
        const prefix = `test-${uuid()}`;
        const { queue, got } = await started(prefix, 8);
        const sender = new RedisQueue(`Sender${uuid()}`, {
            logger: quiet,
            prefix,
            host: HOST,
            port: PORT,
        });
        const probe = new Redis({ host: HOST, port: PORT });

        try {
            await sender.start();
            await queue.stop();
            await Promise.all(
                Array.from({ length: 20 }, (_, n) =>
                    sender.send(queue.name, { n }),
                ),
            );

            // a send is answered before its push lands: wait for all of them
            const key = `${prefix}:${queue.name}`;
            const deadline = Date.now() + 3000;

            while ((await probe.llen(key)) < 20 && Date.now() < deadline) {
                await wait(20);
            }

            await wait(200);
            assert.deepEqual(got, []);
            assert.equal(await probe.llen(key), 20);
        } finally {
            probe.disconnect();
            await sender.destroy();
            await queue.destroy();
        }
    });
});
