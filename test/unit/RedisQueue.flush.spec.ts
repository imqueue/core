/*!
 * RedisQueue Unit Tests: writes the broker has not answered yet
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
import '../mocks/index.js';
import assert from 'node:assert/strict';
import { randomUUID as uuid } from 'node:crypto';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { RedisQueue } from '../../src/index.js';
import { logger, RedisClientMock } from '../mocks/index.js';

/** LPUSH answers held back, as a broker on a slow link answers them late. */
const held: Array<(err: Error | null) => void> = [];
const lpush = RedisClientMock.prototype.lpush;
describe('RedisQueue writes the broker has not answered', () => {
    beforeEach(() => {
        RedisClientMock.prototype.lpush = function (
            this: RedisClientMock,
            key: string,
            value: any,
            cb?: any,
        ): number {
            held.push(err =>
                lpush.call(this, key, value, (_: unknown, n: number) =>
                    cb?.(err, n),
                ),
            );

            return 1;
        };
    });

    afterEach(() => {
        RedisClientMock.prototype.lpush = lpush;
        held.splice(0).forEach(answer => answer(null));
    });

    it('flush() says when the broker did not answer in time, and never rejects', async () => {
        const rq = new RedisQueue(uuid(), { logger });

        await rq.start();
        await rq.send(uuid(), { answer: 'late' });

        assert.equal(await rq.flush(30), false);

        held.shift()?.(null);
        assert.equal(await rq.flush(30), true);
        await rq.destroy();
    });

    it('a write the broker refused counts as answered', async () => {
        const rq = new RedisQueue(uuid(), { logger });

        await rq.start();
        await rq.send(uuid(), { answer: 'refused' }, undefined, () => {});

        const flushed = rq.flush(1000);

        held.shift()?.(new Error('OOM'));
        assert.equal(await flushed, true);
        await rq.destroy();
    });

    it('flush() with nothing sent answers at once', async () => {
        const rq = new RedisQueue(uuid(), { logger });

        await rq.start();
        assert.equal(await rq.flush(1), true);
        await rq.destroy();
    });
});
