/*!
 * IMQ Unit Test Mocks: redis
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
import { mock } from 'node:test';
import { EventEmitter } from 'node:events';
import { createHash, Hash } from 'node:crypto';
import { moduleMockOptions } from './mockBuiltin.js';

function sha1(str: string) {
    let sha: Hash = createHash('sha1');
    sha.update(str);
    return sha.digest('hex');
}

/**
 * @implements {IRedisClient}
 */
export class RedisClientMock extends EventEmitter {
    private static __queues__: any = {};
    private static __clientList: any = {};
    private __rt: any;
    private __unblock?: () => void;
    private static __ids = 0;
    private static __byId: Map<number, RedisClientMock> = new Map();
    public __id: number = ++RedisClientMock.__ids;
    private static __keys: any = {};
    private static __scripts: any = {};
    private static readonly __notifyEventsParam = 'notify-keyspace-events';
    private static __notifyEvents: string = '';
    private __name: string = '';
    public connected: boolean = true;
    public status = 'ready';
    /**
     * Stand-in for the client's underlying socket. The queue installs a
     * durable `error` listener on it during teardown, so the mock has to carry
     * something that can hold one.
     */
    public stream: EventEmitter = new EventEmitter();
    public options: any;

    constructor(options: any = {}) {
        super();
        this.options = options;
        RedisClientMock.__byId.set(this.__id, this);
        setTimeout(() => {
            this.emit('ready', this);
        });

        if (options.connectionName) {
            this.__name = options.connectionName;
            RedisClientMock.__clientList[options.connectionName] = true;
        }
    }

    public end() {}

    public ping(): Promise<string> {
        return Promise.resolve('PONG');
    }

    public quit() {
        return new Promise(resolve => resolve(undefined));
    }

    public connect() {
        return new Promise(resolve => resolve(undefined));
    }

    private static __expires: Map<string, number> = new Map();

    /** Drops a key whose expiry passed, as the broker would */
    private static lapse(key: string): void {
        const at = RedisClientMock.__expires.get(key);

        if (at !== undefined && at <= Date.now()) {
            RedisClientMock.__expires.delete(key);
            delete RedisClientMock.__keys[key];
        }
    }

    public set(...args: any[]): Promise<any> {
        const self = RedisClientMock;
        const cb = typeof args.at(-1) === 'function' ? args.pop() : undefined;
        const [key, val, ...rest] = args;
        const flags = rest.map((arg: any) => String(arg).toUpperCase());
        const px = flags.indexOf('PX');

        self.lapse(key);

        if (flags.includes('NX') && self.__keys[key] !== undefined) {
            this.cbExecute(cb, null, null);

            return Promise.resolve(null);
        }

        self.__keys[key] = val;

        if (px >= 0) {
            self.__expires.set(key, Date.now() + Number(rest[px + 1]));
        } else {
            self.__expires.delete(key);
        }

        this.cbExecute(cb, null, 'OK');

        return Promise.resolve(flags.length ? 'OK' : 1);
    }

    public async pttl(key: string): Promise<number> {
        const self = RedisClientMock;

        self.lapse(key);

        if (self.__keys[key] === undefined) {
            return -2;
        }

        const at = self.__expires.get(key);

        return at === undefined ? -1 : at - Date.now();
    }

    public async get(key: string): Promise<string | null> {
        RedisClientMock.lapse(key);

        return RedisClientMock.__keys[key] ?? null;
    }

    public async mget(...keys: string[]): Promise<(string | null)[]> {
        return keys.map(key => {
            RedisClientMock.lapse(key);

            return RedisClientMock.__keys[key] ?? null;
        });
    }

    public async eval(script: string, _n: number, key: string, ...argv: any[]) {
        const self = RedisClientMock;

        self.lapse(key);

        const held = self.__keys[key];

        if (/'pttl'/.test(script) && !/'PX'/.test(script)) {
            if (
                held !== undefined &&
                !self.__expires.has(key) &&
                held === argv[1]
            ) {
                self.__keys[key] = argv[0];

                return 1;
            }

            return 0;
        }

        if (/'pttl'/.test(script)) {
            if (
                held !== undefined &&
                !self.__expires.has(key) &&
                held === argv[2]
            ) {
                self.__keys[key] = argv[0];
                self.__expires.set(key, Date.now() + Number(argv[1]));

                return 1;
            }

            return 0;
        }

        if (held === undefined || held !== argv[0]) {
            return 0;
        }

        if (/'pexpire'/.test(script)) {
            self.__expires.set(key, Date.now() + Number(argv[1]));

            return 1;
        }

        if (/'del'/.test(script)) {
            delete self.__keys[key];
            self.__expires.delete(key);

            return 1;
        }

        return 0;
    }

    public setnx(...args: any[]): number {
        const self = RedisClientMock;
        const key = args.shift();
        let result = 0;
        if (String(key).endsWith(':watch:lock')) {
            if (typeof self.__keys[key] === 'undefined') {
                self.__keys[key] = args.shift();
                result = 1;
            }
        }

        this.cbExecute(args.pop(), null, result);

        return result;
    }

    public lpush(key: string, value: any, cb?: any): number {
        const self = RedisClientMock;
        if (!self.__queues__[key]) {
            self.__queues__[key] = [];
        }
        self.__queues__[key].push(value);
        this.cbExecute(cb, null, 1);
        return 1;
    }

    public async brpop(...args: any[]): Promise<string[]> {
        const [key, timeout, cb] = args;
        const q = RedisClientMock.__queues__[key] || [];
        if (!q.length) {
            if (this.__rt) {
                clearTimeout(this.__rt);
            }

            return new Promise(resolve => {
                this.__unblock = () => {
                    clearTimeout(this.__rt);
                    this.__unblock = undefined;
                    resolve(null as any);
                };
                this.__rt = setTimeout(() => {
                    this.__unblock = undefined;
                    resolve(this.brpop(key, timeout, cb));
                }, timeout || 100);
            });
        } else {
            const result = [key, q.shift()];

            this.cbExecute(cb, null, result);

            return result;
        }
    }

    public async blmpop(...args: any[]): Promise<[string, string[]] | null> {
        const [timeout, , key, , , count] = args;
        const q = RedisClientMock.__queues__[key] || [];

        if (!q.length) {
            if (this.__rt) {
                clearTimeout(this.__rt);
            }

            return new Promise(resolve => {
                this.__unblock = () => {
                    clearTimeout(this.__rt);
                    this.__unblock = undefined;
                    resolve(null);
                };
                this.__rt = setTimeout(() => {
                    this.__unblock = undefined;
                    resolve(this.blmpop(...args));
                }, timeout || 100);
            });
        }

        return [key, q.splice(0, Number(count) || 1)];
    }

    public async brpoplpush(
        from: string,
        to: string,
        timeout: number,
        cb?: Function,
    ): Promise<string> {
        const fromQ = (RedisClientMock.__queues__[from] =
            RedisClientMock.__queues__[from] || []);
        const toQ = (RedisClientMock.__queues__[to] =
            RedisClientMock.__queues__[to] || []);
        if (!fromQ.length) {
            if (this.__rt) {
                clearTimeout(this.__rt);
            }

            return new Promise(resolve => {
                this.__rt = setTimeout(
                    () => resolve(this.brpoplpush(from, to, timeout, cb)),
                    timeout || 100,
                );
            });
        } else {
            toQ.push(fromQ.shift());
            if (cb) {
                cb(null, '1');
            }

            return '1';
        }
    }

    public async lmove(
        from: string,
        to: string,
        _fromSide?: string,
        _toSide?: string,
        cb?: Function,
    ): Promise<string | null> {
        const qs = RedisClientMock.__queues__;
        const fromQ = (qs[from] = qs[from] || []);

        if (!fromQ.length) {
            this.cbExecute(cb, null, null);

            return null;
        }

        const element = fromQ.shift();

        (qs[to] = qs[to] || []).push(element);
        this.cbExecute(cb, null, element);

        return element;
    }

    public async blmove(
        from: string,
        to: string,
        _fromSide?: string,
        _toSide?: string,
        timeout?: number,
    ): Promise<string | null> {
        const deadline = Date.now() + (Number(timeout) || 0.1) * 1000;

        while (true) {
            const qs = RedisClientMock.__queues__;
            const fromQ = (qs[from] = qs[from] || []);

            if (fromQ.length) {
                const element = fromQ.shift();

                (qs[to] = qs[to] || []).push(element);

                return element;
            }

            if (Date.now() >= deadline) {
                return null;
            }

            await new Promise(resolve => {
                this.__rt = setTimeout(resolve, 25);
            });
        }
    }

    public llen(key: string, cb?: Function): number {
        const q = RedisClientMock.__queues__[key] || [];
        this.cbExecute(cb, null, q.length);
        return q.length;
    }

    public lrange(
        key: string,
        start: number,
        stop: number,
        cb?: Function,
    ): boolean {
        const q = (RedisClientMock.__queues__[key] =
            RedisClientMock.__queues__[key] || []);
        const result = q.splice(start, stop);
        this.cbExecute(cb, null, result);
        return result;
    }

    public scan(...args: any[]): (string | string[])[] {
        const cb = args.pop();
        const qs = RedisClientMock.__queues__;
        const found: string[] = [];
        for (let q of Object.keys(qs)) {
            if (q.match(/worker/)) {
                found.push(q);
            }
        }
        const result = ['0', found];
        this.cbExecute(cb, null, result);
        return result;
    }

    public script(...args: any[]): unknown {
        const cmd = args.shift();
        const scriptOrHash = args.shift();
        const cb = args.pop();
        const isCb = typeof cb === 'function';

        if (cmd === 'LOAD') {
            const hash = sha1(scriptOrHash);
            RedisClientMock.__scripts[hash] = scriptOrHash;
            if (isCb) {
                cb(null, hash);
            }
            return hash;
        }
        if (cmd === 'EXISTS') {
            const hash = RedisClientMock.__scripts[scriptOrHash] !== undefined;

            if (isCb) {
                cb(null, hash);
            }

            return [Number(hash)];
        }

        return [0];
    }

    public client(...args: any[]): string | boolean {
        const self = RedisClientMock;
        const cmd = args.shift();
        const cb =
            typeof args[args.length - 1] === 'function'
                ? args.pop()
                : undefined;
        const name = args.shift();

        if (cmd === 'LIST') {
            const result = Object.keys(self.__clientList)
                .map((name: string, id: number) => `id=${id} name=${name}`)
                .join('\n');

            this.cbExecute(cb, null, result);
            return result;
        } else if (cmd === 'SETNAME') {
            this.__name = name;
            self.__clientList[name] = true;
        } else if (cmd === 'ID') {
            return Promise.resolve(this.__id) as any;
        } else if (cmd === 'UNBLOCK') {
            const blocked = self.__byId.get(Number(name));
            const pending = blocked?.__unblock;

            pending?.();

            return Promise.resolve(pending ? 1 : 0) as any;
        }

        this.cbExecute(cb, null, true);
        return true;
    }

    public exists(...args: any[]): boolean {
        const key = args.shift();
        const result = RedisClientMock.__keys[key] !== undefined;
        this.cbExecute(args.pop(), null, result);
        return result;
    }

    public psubscribe(...args: any[]): Promise<number> {
        this.cbExecute(args.pop(), null, 1);
        return new Promise(resolve => resolve(1));
    }

    public punsubscribe(...args: any[]): Promise<number> {
        this.cbExecute(args.pop(), null, 1);
        return new Promise(resolve => resolve(1));
    }

    public evalsha(...args: any[]): boolean {
        this.cbExecute(args.pop());
        return true;
    }

    public del(...args: any[]): Promise<number> {
        const self = RedisClientMock;
        let count = 0;
        for (let key of args) {
            if (self.__keys[key] !== undefined) {
                delete self.__keys[key];
                count++;
            }
            if (self.__queues__[key] !== undefined) {
                delete self.__queues__[key];
                count++;
            }
        }
        this.cbExecute(args.pop(), count);
        return new Promise(resolve => resolve(count));
    }

    public zadd(...args: any[]): boolean {
        const [key, score, value, cb] = args;
        const timeout = score - Date.now();
        setTimeout(() => {
            const toKey = key.split(/:/).slice(0, 2).join(':');
            this.lpush(toKey, value);
        }, timeout);
        this.cbExecute(cb);
        return true;
    }

    public disconnect(): boolean {
        delete RedisClientMock.__clientList[this.__name];
        if (this.__rt) {
            clearTimeout(this.__rt);
            delete this.__rt;
        }
        return true;
    }

    public publish(channel: string, message: string, cb?: any): number {
        this.cbExecute(cb, null, 1);
        return 1;
    }

    public subscribe(channel: string, cb?: any): void {
        this.cbExecute(cb, null, 1);
    }

    public unsubscribe(channel?: string, cb?: any): void {
        this.cbExecute(cb, null, 1);
    }

    // emulates CONFIG GET/SET for notify-keyspace-events only (the single
    // parameter the queue touches), replying in the RESP2 [name, value] shape;
    // any other subcommand/parameter is a no-op returning true
    public config(...args: any[]): Promise<any> {
        const [subcommand, parameter, value] = args;

        if (parameter === RedisClientMock.__notifyEventsParam) {
            if (String(subcommand).toUpperCase() === 'GET') {
                return Promise.resolve([
                    parameter,
                    RedisClientMock.__notifyEvents,
                ]);
            }

            RedisClientMock.__notifyEvents = String(value ?? '');
        }

        return Promise.resolve(true);
    }

    public static get notifyEvents(): string {
        return RedisClientMock.__notifyEvents;
    }

    public static set notifyEvents(flags: string) {
        RedisClientMock.__notifyEvents = flags;
    }

    private cbExecute(cb: any, ...args: any[]): void {
        if (typeof cb === 'function') {
            cb(...args);
        }
    }
}

// The mock must serve both worlds: ESM sources bind the named `Redis`
// export directly, while CommonJS-style consumers read properties off the
// default (`module.exports`) object — so both shapes are registered.
mock.module(
    'ioredis',
    moduleMockOptions({
        default: {
            __esModule: true,
            default: RedisClientMock,
            Redis: RedisClientMock,
        },
        Redis: RedisClientMock,
    }),
);

export * from 'ioredis';
