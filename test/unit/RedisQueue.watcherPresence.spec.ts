/*!
 * RedisQueue watcher presence tests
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
 *
 */
import '../mocks/index.js';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { RedisQueue } from '../../src/index.js';
import { logger, RedisClientMock } from '../mocks/index.js';

const M = RedisClientMock as any;
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const LOCK = 'imq:watch:lock';
let port = 7100;

/**
 * A started queue standing for one process: each gets its own port, so its
 * own shared writer and watcher, as separate processes would.
 */
const copy = async (
    mode: 'clients' | 'key' | undefined,
    extra: object = {},
): Promise<any> => {
    const queue: any = new RedisQueue(`Presence${port}`, {
        logger,
        port: port++,
        watcherCheckDelay: 40,
        safeDelivery: true,
        safeDeliveryTtl: 60000,
        ...(mode ? { watcherPresence: mode } : {}),
        ...extra,
    });

    await queue.start();

    return queue;
};

/** Lets the lock lapse now, as it would after its owner stopped renewing */
const lapse = () => M.__expires.set(LOCK, Date.now() - 1);

/** Stops a copy as a crash would: no unlock, its connections gone */
const crash = (queue: any) => {
    queue.destroyed = true;
    queue.stopWatcherCheck();
    queue.cleanSafeCheckInterval();
    queue.stopAlive();

    for (const name of Object.keys(M.__clientList)) {
        if (name.startsWith(`imq:${queue.name}:`)) {
            delete M.__clientList[name];
        }
    }
};

/** Counts CLIENT LIST reads on every mock connection */
const listReads = () => {
    const spy = mock.method(M.prototype, 'client');

    return () =>
        spy.mock.calls.filter((call: any) => call.arguments[0] === 'LIST')
            .length;
};

describe('RedisQueue watcherPresence', () => {
    const started: any[] = [];

    beforeEach(() => {
        M.__clientList = {};
        M.__keys = {};
        M.__expires.clear();
        M.__queues__ = {};
    });

    afterEach(async () => {
        mock.restoreAll();

        for (const queue of started.splice(0)) {
            await queue.destroy().catch(() => undefined);
        }
    });

    const start = async (...args: Parameters<typeof copy>) => {
        const queue = await copy(...args);

        started.push(queue);

        return queue;
    };

    it("keeps today's lock, with no expiry, by default", async () => {
        const queue = await start(undefined);

        assert.ok(queue.watchOwner);
        assert.equal(await queue.writer.pttl(LOCK), -1);
        assert.equal(queue.watchToken, undefined);
    });

    it('takes the lock with an expiry and its own token in key mode', async () => {
        const queue = await start('key');
        const ttl = await queue.writer.pttl(LOCK);

        assert.ok(queue.watchOwner);
        assert.ok(ttl > 0 && ttl <= 1000, String(ttl));
        assert.equal(M.__keys[LOCK], queue.watchToken);
        assert.match(queue.watchToken, /^pid:\d+:host:/);
    });

    it('reads no client list in a fleet of key copies', async () => {
        const reads = listReads();
        const queues = [await start('key'), await start('key')];

        await start('key');
        await wait(200);

        assert.equal(reads(), 0);
        assert.equal(queues.filter(queue => queue.watchOwner).length, 1);
    });

    it('renews the lock while the owner lives', async () => {
        const queue = await start('key');

        M.__expires.set(LOCK, Date.now() + 100);
        await wait(120);

        assert.ok(queue.watchOwner);
        assert.ok((await queue.writer.pttl(LOCK)) > 500);
    });

    it('passes the watcher to one other key copy when the owner dies', async () => {
        const owner = await start('key');
        const others = [await start('key'), await start('key')];

        crash(owner);
        lapse();
        await wait(200);

        assert.equal(others.filter(queue => queue.watchOwner).length, 1);
    });

    it('steps down when its lock lapsed and another took it', async () => {
        const owner = await start('key');
        const other = await start('key');

        owner.stopWatcherCheck();
        lapse();
        await wait(150);

        assert.ok(other.watchOwner, 'the other copy takes the lapsed lock');
        await owner.runWatcherCheck();
        assert.equal(owner.watchOwner, false);
        assert.equal(M.__keys[LOCK], other.watchToken);
    });

    it('never takes a lock that has an expiry, whatever the client list says', async () => {
        const owner = await start('key');
        const other = await start('key');

        for (const name of Object.keys(M.__clientList)) {
            if (name.includes(':watcher:')) {
                delete M.__clientList[name];
            }
        }

        await other.runWatcherCheck();
        assert.equal(other.watchOwner, false);
        assert.equal(M.__keys[LOCK], owner.watchToken);
    });

    it('releases only its own lock', async () => {
        const owner = await start('key');

        M.__keys[LOCK] = 'someone else';
        await owner.destroy();

        assert.equal(M.__keys[LOCK], 'someone else');
    });

    it('leaves a clients owner alone while its watcher is listed', async () => {
        const owner = await start('clients');
        const reads = listReads();
        const other = await start('key');

        await other.runWatcherCheck();

        assert.ok(owner.watchOwner);
        assert.equal(other.watchOwner, false);
        assert.equal(await other.writer.pttl(LOCK), -1);
        assert.ok(reads() > 0, 'a lock without expiry is judged by the list');
    });

    it('takes over from a dead clients owner, and only one copy does', async () => {
        const owner = await start('clients');
        const others = [
            await start('key'),
            await start('key'),
            await start('clients'),
        ];

        crash(owner);
        await wait(250);

        assert.equal(others.filter(queue => queue.watchOwner).length, 1);
    });

    it('takes an unexpiring lock only when seen orphaned twice', async () => {
        const queue = await start('key');

        queue.stopWatcherCheck();
        await queue.unlock();
        queue.watchOwner = false;
        queue.destroyWatcher();
        M.__keys[LOCK] = 'a clients owner, not yet connected';

        await queue.runWatcherCheck();
        assert.equal(queue.watchOwner, false, 'first sighting');

        M.__keys[LOCK] = 'another clients owner';
        await queue.runWatcherCheck();
        assert.equal(queue.watchOwner, false, 'a different lock is new');

        await queue.runWatcherCheck();
        assert.ok(queue.watchOwner, 'the same orphan seen again');
    });

    it("never clears a key owner's lock from a clients copy", async () => {
        const other = await start('clients');

        other.stopWatcherCheck();
        await other.unlock();
        other.watchOwner = false;
        other.destroyWatcher();
        M.__keys[LOCK] = 'a key owner, not yet connected';
        M.__expires.set(LOCK, Date.now() + 60000);

        await other.resolveWatchLock();

        assert.equal(M.__keys[LOCK], 'a key owner, not yet connected');
        assert.equal(other.watchOwner, false);
    });

    it('leaves a clients copy seeing a key owner as present', async () => {
        const owner = await start('key');
        const other = await start('clients');

        await other.runWatcherCheck();

        assert.ok(owner.watchOwner);
        assert.equal(other.watchOwner, false);
    });

    it('marks its leases and keeps an alive key', async () => {
        const queue = await start('key');
        let finish = () => {};

        queue.on(
            'message',
            () => new Promise<void>(resolve => (finish = resolve)),
        );

        const alive = Object.keys(M.__keys).filter(key =>
            key.startsWith('imq:alive:pid:'),
        );

        assert.equal(alive.length, 1);
        assert.ok(M.__expires.get(alive[0]) > Date.now());

        await queue.send(queue.name, { one: 1 });
        await wait(100);

        const leases = Object.keys(M.__queues__).filter(key =>
            key.includes(':worker:'),
        );

        finish();
        assert.equal(leases.length, 1);
        assert.match(leases[0], /:worker:hb-[^:]+:pid:\d+:host:/);
    });

    it('marks no lease and writes no alive key by default', async () => {
        await start(undefined);

        assert.equal(
            Object.keys(M.__keys).filter(key => key.includes(':alive:')).length,
            0,
        );
    });

    it('judges a marked lease by its owner key and deadline', () => {
        const queue: any = new RedisQueue('Judge', {
            logger,
            watcherPresence: 'key',
        });
        const later = Date.now() + 60000;
        const owner = 'pid:1:host:a';
        const marked = `imq:Q:worker:hb-x:${owner}:${later}`;
        const plain = `imq:Q:worker:x:${owner}:${later}`;
        const spent = `imq:Q:worker:hb-x:${owner}:${Date.now() - 1}`;
        const now = Date.now();

        assert.equal(
            queue.isAbandoned(marked, now, undefined, new Set([owner])),
            false,
        );
        assert.equal(
            queue.isAbandoned(marked, now, undefined, new Set()),
            true,
        );
        assert.equal(
            queue.isAbandoned(spent, now, undefined, new Set([owner])),
            true,
        );
        assert.equal(
            queue.isAbandoned(plain, now, undefined, new Set()),
            false,
        );
        assert.equal(
            queue.isAbandoned(
                `imq:Q:worker:x:${owner}:${now - 1}`,
                now,
                undefined,
                new Set(),
            ),
            true,
        );
    });

    /** An owner whose timers are stopped, so a test runs each sweep itself */
    const quietOwner = async (extra: object = {}) => {
        const owner = await start('key', extra);

        await wait(20);
        owner.stopWatcherCheck();
        owner.cleanSafeCheckInterval();

        return owner;
    };

    /** A sweep run just after an on-time renewal, as in steady state */
    const steadySweep = async (owner: any) => {
        owner.watchRenewedAt = Date.now();
        await owner.runSafeCheck();
    };

    const leases = (owner: any) => {
        const later = Date.now() + 60000;
        const dead = `imq:${owner.name}:worker:hb-d:pid:1:host:gone:${later}`;
        const live = `imq:${owner.name}:worker:hb-l:pid:2:host:here:${later}`;

        M.__queues__[dead] = ['dead message'];
        M.__queues__[live] = ['live message'];

        return { dead, live, alive: 'imq:alive:pid:2:host:here' };
    };

    it("brings a dead key worker's lease back, and not a live one's", async () => {
        const owner = await quietOwner();
        const { dead, live, alive } = leases(owner);

        M.__keys[alive] = '1';
        await steadySweep(owner);
        await steadySweep(owner);

        assert.equal(M.__queues__[dead]?.length ?? 0, 0);
        assert.deepEqual(M.__queues__[live], ['live message']);
    });

    it("returns nothing for missing keys on a new owner's first sweep", async () => {
        const owner = await quietOwner();
        const { dead, live } = leases(owner);

        owner.sweptSinceTaking = false;
        await steadySweep(owner);

        assert.deepEqual(M.__queues__[dead], ['dead message']);
        assert.deepEqual(M.__queues__[live], ['live message']);

        await steadySweep(owner);

        assert.equal(M.__queues__[dead]?.length ?? 0, 0, 'second sweep');
    });

    it('still returns a spent lease on a first sweep', async () => {
        const owner = await quietOwner();
        const spent = `imq:${owner.name}:worker:hb-s:pid:5:host:h:${Date.now() - 1}`;

        M.__queues__[spent] = ['spent message'];
        owner.sweptSinceTaking = false;
        await steadySweep(owner);

        assert.equal(M.__queues__[spent]?.length ?? 0, 0);
    });

    it('rides out a blip that took every alive key, renewal late', async () => {
        const owner = await quietOwner();
        const { dead, live, alive } = leases(owner);

        const gone = 'imq:alive:pid:1:host:gone';

        // steady before the blip, both workers alive
        M.__keys[alive] = '1';
        M.__keys[gone] = '1';
        await steadySweep(owner);
        assert.deepEqual(M.__queues__[dead], ['dead message']);

        // the blip: every worker's key is gone and the owner's renewal is late;
        // one worker died in it
        delete M.__keys[alive];
        delete M.__keys[gone];
        owner.watchRenewedAt = Date.now() - 10 * 40;
        await owner.runSafeCheck();
        assert.equal(owner.sweptSinceTaking, true);

        assert.deepEqual(M.__queues__[live], ['live message']);
        assert.deepEqual(M.__queues__[dead], ['dead message']);

        // the live worker renews before the next sweep; the dead one cannot
        M.__keys[alive] = '1';
        await steadySweep(owner);

        assert.deepEqual(M.__queues__[live], ['live message']);
        assert.equal(M.__queues__[dead]?.length ?? 0, 0);
    });

    it('keeps a live key through any outage an owner still trusts', async () => {
        for (const watcherCheckDelay of [40, 500, 1000, 2000, 5000, 30000]) {
            const queue: any = new RedisQueue('Invariant', {
                logger,
                watcherCheckDelay,
                watcherPresence: 'key',
            });

            assert.ok(
                queue.aliveTtl - queue.aliveEvery > queue.steadyWithin,
                `at ${watcherCheckDelay} ms`,
            );
        }
    });

    for (const outage of [1.1, 1.25, 1.4]) {
        it(`returns no live lease after an outage of ${outage} periods`, async () => {
            const period = 2000;
            const owner = await quietOwner({ watcherCheckDelay: period });
            const { live, alive } = leases(owner);

            M.__keys[alive] = '1';
            await steadySweep(owner);
            assert.deepEqual(M.__queues__[live], ['live message']);

            const now = Date.now();

            // the worst case: the worker renewed its key half a period before
            // the outage began and not since; the owner's renewal is the first
            // thing to land on reconnect
            M.__keys[alive] = '1';
            M.__expires.set(
                alive,
                now - period / 2 - outage * period + owner.aliveTtl,
            );
            owner.watchRenewedAt = now - outage * period;
            await owner.runSafeCheck();

            assert.deepEqual(M.__queues__[live], ['live message']);
        });
    }

    it("returns nothing when it takes over while live workers' keys just lapsed", async () => {
        const first = await quietOwner();
        const second = await start('key');
        const { live, alive } = leases(first);

        second.stopWatcherCheck();
        crash(first);
        lapse();
        await second.runWatcherCheck();
        assert.ok(second.watchOwner, 'the second copy takes the lock');
        second.cleanSafeCheckInterval();
        // its first sweep, run at once on taking the lock, has finished
        await wait(20);
        assert.equal(second.sweptSinceTaking, true);
        assert.deepEqual(M.__queues__[live], ['live message']);

        // the live worker renews within half a period, before the next sweep
        M.__keys[alive] = '1';
        await steadySweep(second);

        assert.deepEqual(M.__queues__[live], ['live message']);
    });

    it('reads owners from the client list in linear time', async () => {
        const owner = await quietOwner();
        const hostile = 'pid:9:host:'.repeat(50000);
        const started = Date.now();
        const owners = owner.connectedOwners(
            `id=1 name=imq:A:reader:pid:7:host:box-1 x=1\nid=2 name=${hostile} \n`,
        );

        assert.ok(owners.has('pid:7:host:box-1'));
        assert.ok(Date.now() - started < 500);
    });

    it('judges an unmarked lease by the client list, read only then', async () => {
        const owner = await start('key');
        const later = Date.now() + 60000;
        const dead = `imq:${owner.name}:worker:d:pid:3:host:gone:${later}`;
        const live = `imq:${owner.name}:worker:l:pid:4:host:here:${later}`;

        M.__clientList['imq:Other:reader:pid:4:host:here'] = true;
        M.__queues__[dead] = ['dead message'];
        M.__queues__[live] = ['live message'];

        const reads = listReads();

        await owner.runSafeCheck();
        assert.equal(reads(), 1);

        assert.equal(M.__queues__[dead]?.length ?? 0, 0);
        assert.deepEqual(M.__queues__[live], ['live message']);
    });

    it('works as clients when the check delay is 0', async () => {
        const queue = await start('key', { watcherCheckDelay: 0 });

        assert.equal(queue.keyPresence, false);
        assert.equal(await queue.writer.pttl(LOCK), -1);
    });
});
