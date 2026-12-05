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

    it('keeps a lock with no expiry by default, naming its owner', async () => {
        const queue = await start(undefined);

        assert.ok(queue.watchOwner);
        assert.equal(await queue.writer.pttl(LOCK), -1);
        assert.equal(M.__keys[LOCK], queue.watchToken);
        assert.match(queue.watchToken, /^pid:\d+:host:\S+:[0-9a-f-]{36}$/);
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

    describe('RedisQueue default-mode watcher lock', () => {
        const started: any[] = [];
        let pid = 900000;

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

        /**
         * A default-mode copy standing for a process of its own: its connection
         * names and its lock carry an owner no other copy in this test shares
         */
        const process = async (): Promise<any> => {
            const queue: any = new RedisQueue(`Lock${port}`, {
                logger,
                port: port++,
                watcherCheckDelay: 40,
                safeDelivery: true,
                safeDeliveryTtl: 60000,
            });

            queue.owner = `pid:${pid++}:host:lock-test`;
            await queue.start();
            started.push(queue);

            return queue;
        };

        /** A copy that checks only when the test says, holding nothing */
        const idle = async (): Promise<any> => {
            const queue = await process();

            queue.stopWatcherCheck();

            if (queue.watchOwner) {
                await queue.unlock();
                queue.watchOwner = false;
                queue.destroyWatcher();
            }

            return queue;
        };

        /** The moment an owner holds the lock and its watcher is not yet connected */
        const takingOwner = async (): Promise<any> => {
            const owner = await process();

            owner.stopWatcherCheck();
            owner.destroyWatcher();

            for (const name of Object.keys(M.__clientList)) {
                if (name.includes(':watcher:')) {
                    delete M.__clientList[name];
                }
            }

            assert.ok(owner.watchOwner);
            assert.notEqual(M.__keys[LOCK], undefined);

            return owner;
        };

        it('leaves a lock whose owner is connected, before its watcher is', async () => {
            const owner = await takingOwner();
            const other = await idle();

            await other.runWatcherCheck();
            await other.runWatcherCheck();

            assert.equal(other.watchOwner, false);
            assert.equal(M.__keys[LOCK], owner.watchToken);
        });

        it('takes a lock whose owner is gone at once, on the first check', async () => {
            const owner = await process();
            const held = owner.watchToken;
            const other = await idle();

            crash(owner);
            await other.runWatcherCheck();

            assert.ok(other.watchOwner);
            assert.notEqual(M.__keys[LOCK], held);
            assert.equal(M.__keys[LOCK], other.watchToken);
            assert.equal(await other.writer.pttl(LOCK), -1);
        });

        it('takes over by compare-and-set, never by deleting', async () => {
            const owner = await process();
            const other = await idle();
            const del = mock.method(M.prototype, 'del');

            crash(owner);
            await other.runWatcherCheck();

            assert.ok(other.watchOwner);
            assert.equal(
                del.mock.calls.filter((call: any) => call.arguments[0] === LOCK)
                    .length,
                0,
            );
        });

        it('does not take a lock that changed after it was judged', async () => {
            const owner = await process();
            const other = await idle();
            const get = M.prototype.get;

            crash(owner);
            mock.method(
                M.prototype,
                'get',
                async function (this: any, key: string) {
                    const seen = await get.call(this, key);

                    // another copy takes it between this read and the takeover
                    M.__keys[LOCK] = 'pid:1:host:elsewhere:' + '0'.repeat(36);

                    return seen;
                },
            );
            await other.resolveWatchLock();

            assert.equal(other.watchOwner, false);
            assert.equal(
                M.__keys[LOCK],
                'pid:1:host:elsewhere:' + '0'.repeat(36),
            );
        });

        it("lets one of two copies take a gone owner's lock", async () => {
            const owner = await process();
            const others = [await idle(), await idle(), await idle()];

            crash(owner);
            await Promise.all(others.map(queue => queue.resolveWatchLock()));

            assert.equal(others.filter(queue => queue.watchOwner).length, 1);
        });

        it('takes a lock naming nobody only when seen so on two checks in a row', async () => {
            const other = await idle();

            M.__keys[LOCK] = '';

            await other.runWatcherCheck();
            assert.equal(other.watchOwner, false, 'first sighting');

            await other.runWatcherCheck();
            assert.ok(other.watchOwner, 'second sighting');
        });

        it("judges a lock naming its own process under another token as nobody's", async () => {
            const other = await idle();

            M.__keys[LOCK] = `${other.owner}:${'1'.repeat(36)}`;

            await other.runWatcherCheck();
            assert.equal(other.watchOwner, false, 'first sighting');

            await other.runWatcherCheck();
            assert.ok(other.watchOwner, 'second sighting');
        });

        it('steps down when the lock no longer holds its value', async () => {
            const owner = await process();

            owner.stopWatcherCheck();
            // an older copy deletes the lock and takes it with an empty value
            M.__keys[LOCK] = '';

            await owner.runWatcherCheck();

            assert.equal(owner.watchOwner, false);
            assert.equal(owner.watcher, undefined);
            assert.equal(M.__keys[LOCK], '');
        });

        it('reads the lock once per check as owner, and not at all otherwise', async () => {
            const owner = await process();
            const other = await idle();

            owner.stopWatcherCheck();

            const get = mock.method(M.prototype, 'get');

            await owner.runWatcherCheck();
            assert.equal(get.mock.callCount(), 1, 'owner');

            await other.runWatcherCheck();
            assert.equal(
                get.mock.callCount(),
                1,
                'a copy that finds a watcher',
            );
        });

        it('releases only a lock that still holds its value', async () => {
            const owner = await process();

            M.__keys[LOCK] = 'an older copy took it';
            await owner.unlock();

            assert.equal(M.__keys[LOCK], 'an older copy took it');
        });

        /** A lock-free gate on script loading, so a take stays in flight */
        const holdScripts = (): (() => void) => {
            let open!: () => void;
            const opened = new Promise<void>(resolve => (open = resolve));
            const script = M.prototype.script;

            mock.method(
                M.prototype,
                'script',
                async function (this: any, ...args: any[]) {
                    await opened;

                    return script.apply(this, args);
                },
            );

            return open;
        };

        it("takes a connected owner's lock on the third check with no watcher, not the second", async () => {
            const owner = await takingOwner();
            const other = await idle();

            await other.runWatcherCheck();
            await other.runWatcherCheck();
            assert.equal(other.watchOwner, false, 'second sighting');

            await other.runWatcherCheck();
            assert.ok(other.watchOwner, 'third sighting');
            assert.equal(M.__keys[LOCK], other.watchToken);

            await owner.runWatcherCheck();
            assert.equal(owner.watchOwner, false, 'the old owner steps down');
            assert.equal(
                [owner, other].filter(queue => queue.watchOwner).length,
                1,
            );
        });

        it('counts again when the lock changes between sightings', async () => {
            const owner = await takingOwner();
            const other = await idle();

            await other.runWatcherCheck();
            await other.runWatcherCheck();

            owner.watchToken = `${owner.owner}:${'2'.repeat(36)}`;
            M.__keys[LOCK] = owner.watchToken;

            await other.runWatcherCheck();
            await other.runWatcherCheck();
            assert.equal(
                other.watchOwner,
                false,
                'second sighting of the new value',
            );

            await other.runWatcherCheck();
            assert.ok(other.watchOwner, 'third sighting of the new value');
        });

        it('counts again when a watcher was seen between sightings', async () => {
            await takingOwner();
            const other = await idle();
            const watcher = 'imq:Elsewhere:watcher:pid:1:host:elsewhere';

            await other.runWatcherCheck();
            await other.runWatcherCheck();

            M.__clientList[watcher] = true;
            await other.runWatcherCheck();
            delete M.__clientList[watcher];

            await other.runWatcherCheck();
            await other.runWatcherCheck();
            assert.equal(other.watchOwner, false, 'second sighting since');

            await other.runWatcherCheck();
            assert.ok(other.watchOwner, 'third sighting since');
        });

        it('judges the lock by a client list asked after reading it', async () => {
            const owner = await takingOwner();
            const other = await idle();
            const lists = (RedisQueue as any).clientLists;

            // a sibling's list in flight, asked before the owner connected
            lists[other.poolKey] = Promise.resolve('id=0 name=nobody');

            try {
                await other.resolveWatchLock();
            } finally {
                delete lists[other.poolKey];
            }

            assert.equal(other.watchOwner, false);
            assert.equal(M.__keys[LOCK], owner.watchToken);
        });

        it('releases a lock it took on destroy, before its watcher started', async () => {
            const queue = await idle();
            const open = holdScripts();
            const taking = queue.initWatcher();

            await new Promise(resolve => setTimeout(resolve, 10));
            assert.equal(M.__keys[LOCK], queue.watchToken, 'the lock is taken');
            assert.equal(queue.watchOwner, false, 'not yet owned');

            await queue.destroy();
            assert.equal(M.__keys[LOCK], undefined, 'released on destroy');

            open();
            await taking;
            assert.equal(queue.watchOwner, false);
            assert.equal(queue.watcher, undefined);
        });

        it('joins a second take of the watcher to the one in flight', async () => {
            const queue = await idle();
            const open = holdScripts();
            const connect = mock.method(queue, 'connect');
            const first = queue.initWatcher();

            await new Promise(resolve => setTimeout(resolve, 10));

            const second = queue.initWatcher();

            await new Promise(resolve => setTimeout(resolve, 80));
            open();
            await Promise.all([first, second]);

            assert.ok(queue.watchOwner);
            assert.equal(
                connect.mock.calls.filter(
                    (call: any) => call.arguments[0] === 'watcher',
                ).length,
                1,
            );
        });

        it('does not bring back a watcher it stepped down from', async () => {
            const owner = await process();

            owner.stopWatcherCheck();
            owner.reconnecting.watcher = true;
            M.__keys[LOCK] = '';
            await owner.confirmWatch();
            await owner.reconnectNow('watcher');

            assert.equal(owner.watchOwner, false);
            assert.equal(owner.watcher, undefined);
            assert.equal(
                Object.keys(M.__clientList).filter(name =>
                    name.includes(':watcher:'),
                ).length,
                0,
            );
        });

        it('never ends with two owners when the owner is taking and another checks', async () => {
            const owner = await takingOwner();
            const other = await idle();

            await other.initWatcher();

            assert.equal(
                [owner, other].filter(queue => queue.watchOwner).length,
                1,
            );
        });
    });
});
