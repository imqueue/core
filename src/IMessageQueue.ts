/*!
 * Basic types and interfaces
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
import { EventEmitter } from 'node:events';
import type { ConnectionOptions as TlsOptions } from 'node:tls';
import { IMQMode } from './IMQMode.js';
import { ClusterManager } from './ClusterManager.js';

export { EventEmitter } from 'node:events';

/**
 * Any JSON value.
 *
 * @remarks
 * `undefined` is accepted by the type for ergonomics but is not preserved by
 * serialization — `undefined` properties are silently dropped when a message is
 * sent.
 */
export type AnyJson =
    | boolean
    | number
    | string
    | null
    | undefined
    | JsonArray
    | JsonObject;

/**
 * Represents JSON serializable object
 */
export interface JsonObject {
    /**
     * Any string key mapping to any JSON value.
     */
    [key: string]: AnyJson;
}

/**
 * Represents JSON-serializable array
 */
export interface JsonArray extends Array<AnyJson> {}

/**
 * Minimal logging contract the framework writes diagnostics through. The global
 * `console` satisfies it, and it is the default.
 *
 * Pass an implementation as {@link IMQOptions.logger} to redirect queue output,
 * or a no-op implementation to silence it. The method names match the members of
 * {@link LogLevel}, so a level can be used as a property lookup on a logger.
 */
export interface ILogger {
    /**
     * Writes a message at the `log` level.
     *
     * @param args - values to log
     */
    log(...args: unknown[]): void;

    /**
     * Writes a message at the `info` level.
     *
     * @param args - values to log
     */
    info(...args: unknown[]): void;

    /**
     * Writes a message at the `warn` level.
     *
     * @param args - values to log
     */
    warn(...args: unknown[]): void;

    /**
     * Writes a message at the `error` level.
     *
     * @param args - values to log
     */
    error(...args: unknown[]): void;
}

/**
 * Internal envelope of a queued message as it is stored in Redis: a generated
 * id, the caller's payload, and the name of the queue that sent it.
 *
 * @remarks
 * Consumers never receive this object. The `message` event delivers the payload,
 * the id and the source queue name as three separate arguments.
 */
export interface IMessage {
    /**
     * Unique identifier assigned to the message when it was sent.
     */
    id: string;

    /**
     * The message payload. Must be a JSON object — a bare string, number or
     * array is not a valid message body.
     */
    message: JsonObject;

    /**
     * Name of the queue that produced the message.
     */
    from: string;

    /**
     * Intended delay in milliseconds.
     *
     * @deprecated Inert, and always absent in practice — the Redis adapter never
     * writes this field and never reads it. Delays are carried in the queue's
     * delayed sorted set, not in the message envelope, so pass the delay to
     * {@link IMessageQueue.send} instead. Scheduled for removal in the next major.
     */
    delay?: number;
}

/**
 * Address of a cluster server, as supplied to the cluster membership operations
 * {@link ICluster.add}, {@link ICluster.remove} and {@link ICluster.find}.
 *
 * @remarks
 * Servers are matched by `id` when both sides carry one, and by host and port
 * otherwise. This is {@link IMessageQueueConnection} without the credentials.
 */
export interface IServerInput {
    /**
     * Identifier used to match this server against cluster membership. When
     * omitted, matching falls back to host and port.
     */
    id?: string;

    /**
     * Host name or IP address of the server.
     */
    host: string;

    /**
     * TCP port the server listens on.
     */
    port: number;

    /**
     * How long this server may go unheard, in milliseconds, as announced to a
     * discovering cluster manager — {@link UDPClusterManager} sets it from the
     * interval carried by the server's announcement. Static `cluster` entries
     * leave it out.
     *
     * @remarks
     * {@link ClusteredRedisQueue} uses it as the interval at which it asks a
     * server kept after its announcements lapsed whether it still answers,
     * never less than one second, and one second where it is missing.
     */
    timeout?: number;
}

/**
 * A single queue-host endpoint: where to connect and, optionally, how to
 * authenticate.
 *
 * @remarks
 * Used both as the element type of {@link IMQOptions.cluster} and, through
 * `Partial`, as the connection part of {@link IMQOptions} itself — where it
 * defaults to `localhost:6379` without authentication.
 */
export interface IMessageQueueConnection extends IMessageQueueAuthConnection {
    /**
     * Identifier used to match this endpoint against cluster membership.
     * Meaningful on `cluster` entries only, not at the top level of
     * {@link IMQOptions}.
     */
    id?: string;

    /**
     * Host name or IP address of the queue host.
     *
     * @defaultValue "localhost"
     */
    host: string;

    /**
     * TCP port of the queue host.
     *
     * @defaultValue 6379
     */
    port: number;
}

/**
 * Optional credentials for a queue host, forwarded to the Redis client as
 * `username` and `password`, plus the transport security to reach it with.
 *
 * Supply both credentials for a Redis ACL user, or just `password` for a
 * `requirepass`-only server. Omit both to connect unauthenticated, which is the
 * default.
 */
export interface IMessageQueueAuthConnection {
    /**
     * Redis ACL user name. Omit for a server that only uses `requirepass`.
     */
    username?: string;

    /**
     * Password for the queue host.
     */
    password?: string;

    /**
     * Encrypts this connection with TLS. `true` connects with Node's defaults,
     * verifying the server against the system trust store; an object is handed
     * to `tls.connect()` as given, so supply `ca` for a private certificate
     * authority and `cert` with `key` for mutual TLS.
     *
     * Applies to every channel the queue opens — reader, writer, watcher and
     * subscription alike — so enabling it here encrypts the whole bus. The
     * broker must be listening for TLS (`tls-port`); a server that is not will
     * refuse the handshake rather than fall back to plaintext.
     *
     * @defaultValue undefined
     *
     * @remarks
     * The certificate is verified against {@link IMessageQueueConnection.host}
     * unless `servername` says otherwise. A host that is a bare IP address
     * therefore needs a certificate carrying that address as an IP SAN — reach
     * the broker by the name on its certificate, or set `servername` to it.
     *
     * The writer and watcher connections are shared per server within the
     * process, and that sharing accounts for this option: queues reaching the
     * same host and port under different TLS configurations get separate
     * connections rather than silently inheriting whichever was opened first.
     * Configurations that are equal by value still share.
     *
     * When omitted, the environment is consulted instead — see
     * `IMQ_REDIS_TLS` and its companions in {@link envTls} — which lets a
     * deployment turn encryption on without a code change. Passing `false`
     * declines that fallback and forces a plaintext connection.
     */
    tls?: boolean | TlsOptions;
}

/**
 * Options accepted by every queue implementation.
 *
 * Anything omitted falls back to {@link DEFAULT_IMQ_OPTIONS} — `localhost:6379`,
 * prefix `imq`, cleanup off, safe delivery off, gzip off, a 5000 ms watcher check
 * and safe-delivery TTL, and signal handling on.
 *
 * @remarks
 * Only `cleanup` and `cleanupFilter` are required by the type, even though every
 * constructor and {@link IMQ.create} accepts a `Partial<IMQOptions>` — prefer
 * `Partial<IMQOptions>` when declaring option literals.
 *
 * The inherited `id` is meaningful only on {@link IMQOptions.cluster} entries;
 * the queue itself never reads it.
 */
export interface IMQOptions extends Partial<IMessageQueueConnection> {
    /**
     * Turns on/off the watcher's periodic removal of orphaned keys.
     *
     * @defaultValue false
     *
     * @remarks
     * This is a destructive sweep. Only the instance holding the watcher lock
     * performs it, on the {@link IMQOptions.safeDeliveryTtl} interval, and it
     * deletes every key under `<prefix>:<cleanupFilter>` that does not belong to
     * a currently connected imq client — with one sweep of grace for clients seen
     * during the previous sweep. That means it will delete messages queued for a
     * consumer that is not running, so enable it only where queue names map
     * one-to-one onto live processes.
     */
    cleanup: boolean;

    /**
     * Redis glob pattern, appended to the prefix as `<prefix>:<cleanupFilter>`,
     * selecting which keys the cleanup sweep considers. The default matches
     * every key in the namespace.
     *
     * @defaultValue "*"
     *
     * @remarks
     * This matches Redis key names, not queue names. The same pattern is also
     * matched against connection names when deciding which keys belong to live
     * clients. Used only when {@link IMQOptions.cleanup} is enabled.
     */
    cleanupFilter: string;

    /**
     * Queue adapter vendor name, and the only supported value.
     *
     * @defaultValue "Redis"
     *
     * @remarks
     * Honoured only by {@link IMQ.create}, which throws a `TypeError` for any
     * other value. Ignored when a queue class is instantiated directly, because
     * {@link DEFAULT_IMQ_OPTIONS} carries no `vendor` key.
     */
    vendor?: string;

    /**
     * Global key namespace for everything this queue writes.
     *
     * @defaultValue "imq"
     *
     * @remarks
     * The prefix scopes more than the queue keys: it also scopes the delayed set,
     * the pub/sub channel names, and the watcher election lock
     * `<prefix>:watch:lock`. All queues sharing a prefix on the same Redis host
     * therefore elect exactly one watcher between them, and
     * {@link IMessageQueue.publish} can only reach names inside the same prefix.
     * Use distinct prefixes to isolate unrelated applications on a shared Redis.
     */
    prefix?: string;

    /**
     * Logger used for queue diagnostics.
     *
     * @defaultValue console
     *
     * @remarks
     * Connection lifecycle messages and all internal errors are written here
     * regardless of {@link IMQOptions.verbose} — only verbose messages are gated
     * by it. Pass a no-op {@link ILogger} to silence the queue entirely.
     */
    logger?: ILogger;

    /**
     * Interval in milliseconds of the periodic watcher check.
     *
     * @defaultValue 5000
     *
     * @remarks
     * Each tick re-elects a watcher owner if none exists and, on
     * worker-capable instances, releases due delayed messages — acting as the
     * fallback when Redis keyspace notifications are unavailable. That makes this
     * value the worst-case extra latency for a delayed message. Setting it to `0`
     * disables both behaviours.
     *
     * It also paces the watcher's maintenance sweep, which recovers the
     * messages of workers that have died and drives the
     * {@link IMQOptions.cleanup} pass — so this, not
     * {@link IMQOptions.safeDeliveryTtl}, is the worst-case latency for a
     * crashed worker's message coming back. With the check disabled the sweep
     * falls back to `safeDeliveryTtl`, which on a large budget is very slow;
     * leave it on if safe delivery matters.
     */
    watcherCheckDelay?: number;

    /**
     * Whether this queue takes part in keeping the prefix's watcher.
     *
     * @defaultValue true
     *
     * @remarks
     * One watcher connection per prefix moves delayed messages when they fall
     * due and runs the safe-delivery sweep, and every queue on the prefix
     * looks after it: on start it asks the broker who is connected
     * (`CLIENT LIST`) and becomes the watcher if nobody is, and
     * {@link IMQOptions.watcherCheckDelay} repeats that. `CLIENT LIST` answers
     * with every connection of the broker, so when a new broker joins a large
     * fleet, every queue of every process asks it at once and the queued
     * answers alone can pass the broker's `maxmemory`, which then refuses
     * writes. A queue whose processes send no delayed message and use no safe
     * delivery has no use for the watcher; set `false` and it never asks, never
     * hosts the watcher and runs no watcher check. Delayed messages and safe
     * delivery on the prefix still need some queue with it on.
     */
    watcher?: boolean;

    /**
     * How queues of the prefix tell that the watcher, and a worker holding a
     * safe-delivery lease, are still alive.
     *
     * @defaultValue 'clients'
     *
     * @remarks
     * `'clients'` reads the broker's whole `CLIENT LIST` on every watcher
     * check, in every process with the watcher on, and on every safe-delivery
     * sweep. The answer grows with the number of connections, so in a large
     * fleet these reads can be most of the broker's work.
     *
     * `'key'` reads no client list for either:
     *
     * - The watcher's election lock gets an expiry of twice
     *   `watcherCheckDelay` (at least 1 s), which its owner renews on every
     *   check. An owner that died is replaced within about three check
     *   periods; its successor sweeps at once, returning only leases past
     *   their deadline. Another queue's check is one
     *   `PTTL` of the lock: a lock with an expiry has a live owner; no lock
     *   is free to take. A lock taken by a `'clients'` queue has no expiry,
     *   and only then is the client list read, as `'clients'` would.
     * - A safe-delivery worker keeps a key of its own process alive, renewed
     *   every half check period with an expiry of one and a half, and marks
     *   its leases (`:worker:hb-<id>:…`). The sweep returns a marked lease's
     *   message when its deadline passes or its owner's key has lapsed: at
     *   the default check delay, 5–12.5 s after the owner dies. A lease without the mark (written by a `'clients'`
     *   queue or an older version) is judged as `'clients'` judges it: a
     *   sweep that finds one reads the client list once, so a fleet with
     *   only `'key'` queues never does.
     *
     * Queues in either mode, and older versions, share a prefix safely: one
     * lock decides the owner in both, and a `'key'` owner keeps its watcher
     * connection named as before, so `'clients'` queues still see it.
     * A missing alive key is trusted only from an owner's second sweep after
     * it took the lock or after a gap of more than 1.25 check periods between
     * its renewals, so an outage that let every worker's key lapse returns
     * nothing early. A worker frozen for longer than 1.5 check periods can
     * still have a message it is working on delivered a second time, which
     * `'clients'` does not do; a longer `watcherCheckDelay` tolerates a
     * longer freeze. Delivery is at-least-once in every mode.
     *
     * `'key'` needs `watcherCheckDelay` above 0; with 0 the queue works as
     * `'clients'`. The `cleanup` pass needs the client list in either mode,
     * and in `'key'` mode only the watcher's owner reads it.
     */
    watcherPresence?: 'clients' | 'key';

    /**
     * Enable message compression for serialization. Increases a worker CPU load
     * but decreases network traffic between workers and the queue host. Defaults
     * to `false`.
     *
     * @remarks
     * It decides how this queue writes. Every queue reads plain, gzipped and
     * zstd messages alike, so producers and consumers need not agree on it. A
     * consumer older than that reader still has to agree: there a mismatch
     * fails deserialization, emits an `error` event named `OnMessage` and drops
     * the message permanently, even under {@link IMQOptions.safeDelivery}.
     *
     * Every gzipped byte travels as a character of a UTF-8 string, so about
     * half of them take two bytes on the wire;
     * {@link IMQOptions.compressAbove} is usually the better choice.
     *
     * Applies to queue messages only. {@link IMessageQueue.publish} and
     * {@link IMessageQueue.subscribe} payloads are always plain JSON.
     */
    useGzip?: boolean;

    /**
     * Compress a queue message with zstd when its JSON is longer than this
     * many characters. `0`, the default, never does. Read from
     * `IMQ_COMPRESS_ABOVE` when not given.
     *
     * @remarks
     * Unlike {@link IMQOptions.useGzip} it need not agree between producer and
     * consumer: every queue reads plain, gzipped and zstd messages alike. Turn
     * it on only once every consumer runs a version that reads zstd, and on
     * Node 22.15 or later; an older Node writes plain JSON whatever it says.
     * {@link IMQOptions.useGzip} wins where both are set. Applies to queue
     * messages only, not to {@link IMessageQueue.publish}.
     */
    compressAbove?: number;

    /**
     * Enable guaranteed message delivery. When enabled, reading a message
     * moves it atomically out of the queue into a worker-owned key instead of
     * popping it outright, so a worker that dies before it even starts on a
     * message leaves that message behind for the watcher to re-queue rather
     * than taking it down with the process.
     *
     * The guarantee covers the processing too, not only the hand-off: the
     * worker key is held until the `message` listener has finished with the
     * message, which for a listener returning a promise means until that
     * promise settles. A worker killed at any point before then leaves the
     * message behind to be re-queued.
     *
     * A message comes back on either of two counts. The owning process leaving
     * the broker's client list catches it dying — a fact the broker holds
     * rather than an inference from a clock, so it is noticed as fast as the
     * socket closes and nothing has to be renewed to keep a live lease alive.
     * {@link IMQOptions.safeDeliveryTtl} catches what liveness cannot see: one
     * handler wedged inside a worker that is otherwise up and serving.
     *
     * Delivery is at-least-once in either mode, so handlers should be
     * idempotent: this narrows the window in which in-flight work is lost, it
     * does not close it.
     *
     * @defaultValue false
     */
    safeDelivery?: boolean;

    /**
     * The longest (in milliseconds) a message may be worked on before it is
     * treated as abandoned and moved back onto the queue.
     *
     * @defaultValue 300000
     *
     * @remarks
     * Set it to the longest a handler in this system can legitimately take,
     * with headroom. A slow upstream is the usual reason for a large value — a
     * data vendor with no job API, screen-scraping behind an HTTP call,
     * anything that can take minutes — and a budget below that reclaims a
     * message from a worker still legitimately working on it, handing somebody
     * else a duplicate.
     *
     * This is the **only** thing that recovers a message from a worker that is
     * alive, connected and serving other messages while one handler has wedged
     * on this one. Death of the whole process is caught separately and far
     * faster, by the owner leaving the broker's client list, so this value does
     * not govern how quickly an ordinary crash is recovered from.
     *
     * Two internals follow this value but deliberately do not scale with it:
     *
     * - The watcher's maintenance sweep — which recovers abandoned leases and
     *   drives the {@link IMQOptions.cleanup} pass — runs on
     *   {@link IMQOptions.watcherCheckDelay}, so a dead worker is still noticed
     *   within seconds however generous the budget is. Setting this to `null`
     *   or `undefined` disables that sweep altogether, so neither lease
     *   recovery nor cleanup runs.
     * - The reader's blocking pop is half this value capped at 5000 ms, with a
     *   100 ms floor. The cap matters: a lease deadline is stamped before the
     *   pop that fills the key, so an uncapped wait would hand a message a
     *   sizeable part of its budget already spent.
     */
    safeDeliveryTtl?: number;

    /**
     * The most messages the reader takes from the broker in one blocking
     * read, when {@link IMQOptions.safeDelivery} is off.
     *
     * @defaultValue 1
     *
     * @remarks
     * At 1 the reader issues `BRPOP` and takes one message per round trip,
     * as it always has. Above 1 it issues `BLMPOP … COUNT n` (Redis 7.0 or
     * later), which still blocks while the queue is empty and returns one
     * message when only one waits, but hands over up to `n` waiting
     * messages at once, oldest first, when several wait. The command count
     * per message never rises; under load it falls.
     *
     * Every message of a batch is handed to the `message` listeners at once,
     * in order. On a stop, a batch already taken is handed out whole before
     * the reader stops, so a clean stop loses nothing. A crash, as without
     * this option, loses every message whose handler had not finished — and
     * a batch starts up to `n` handlers in one go, so up to `n - 1` more
     * can be in flight. Keep `n` small (4–8) on a queue several processes
     * read, so one does not take a burst the others could share; a queue only
     * one process reads (a client's reply queue) can take more. Use
     * {@link IMQOptions.safeDelivery} where a message must survive a crash.
     *
     * Ignored under {@link IMQOptions.safeDelivery}, which takes one message
     * per lease. A broker older than Redis 7.0 refuses `BLMPOP` before
     * taking anything; the reader then says so once and reads with `BRPOP`.
     * A value that is not a whole number of at least 1 is read as 1.
     */
    readBatchSize?: number;

    /**
     * Redis servers to spread this queue across. Supplying this — or
     * {@link IMQOptions.clusterManagers} — makes {@link IMQ.create} return a
     * {@link ClusteredRedisQueue}.
     *
     * @remarks
     * Each entry carries its own host, port and optional `id` used for
     * cluster-membership matching. Sends are distributed across the servers by
     * health-aware round-robin, preferring ones whose connection is ready.
     *
     * An entry may carry its own `tls`, overriding the top-level one for that
     * server alone — for a cluster whose members do not share trust anchors.
     * An entry that leaves it out falls back to the top level.
     *
     * Per-entry `username` and `password` remain ignored: the underlying
     * queues authenticate with the top-level credentials.
     */
    cluster?: IMessageQueueConnection[];

    /**
     * Cluster managers that discover and maintain cluster servers dynamically.
     * Supplying this — or {@link IMQOptions.cluster} — makes {@link IMQ.create}
     * return a {@link ClusteredRedisQueue}.
     *
     * @remarks
     * Each manager implements its own server-detection mechanism;
     * {@link UDPClusterManager} discovers members from UDP broadcasts. Implement
     * {@link ClusterManager} to add your own.
     */
    clusterManagers?: ClusterManager[];

    /**
     * How long (ms) a clustered queue must have known a server before
     * {@link ClusteredRedisQueue.publish} prefers it as the one server an
     * event goes to.
     *
     * @defaultValue the `IMQ_PUBLISH_SETTLE_TIME` environment variable, or
     * 7000
     *
     * @remarks
     * A clustered publish goes to one server, and reaches every subscriber
     * only where each of them has already discovered that server and opened
     * the channel on it. Subscribers discover a server at about the time the
     * publisher does, but not at the same moment: a discovered server is
     * therefore not preferred until it has been known this long. The default
     * covers the UDP announcement interval (1 s) plus
     * {@link UDPClusterManagerOptions.aliveTimeoutCorrection} (5 s) — the
     * delay a manager already tolerates between two announcements it hears —
     * plus one more interval for the subscription itself. Set it to match
     * other intervals or corrections where your fleet uses them.
     *
     * Servers listed in {@link IMQOptions.cluster} are settled from the
     * start: every process is configured with them, so nobody has to
     * discover them. When no server has been known long enough — a process
     * that has just started, say — any ready server is used. Ignored with
     * {@link IMQOptions.publishFanOut}.
     */
    publishSettleTime?: number;

    /**
     * Makes {@link ClusteredRedisQueue.publish} write every event to every
     * server of the cluster, as it did before 3.9.0, instead of to one.
     *
     * @defaultValue false
     *
     * @remarks
     * Only for a fleet whose subscribers do not each hold the whole cluster:
     * a subscriber connected to one server alone (a single-host queue, or a
     * cluster manager limited to part of the fleet) receives only what is
     * published on that server. Fan-out costs every server the whole event
     * stream, and delivers each event to a clustered subscriber once per
     * server, so its handlers must deduplicate.
     */
    publishFanOut?: boolean;

    /**
     * Enable process signal handling (SIGTERM, SIGINT, SIGABRT) by the queue.
     * When enabled, the queue releases its watcher lock on these signals and
     * then exits the process. It does not wait for in-flight `message` handlers
     * to finish, so drain those yourself if work in progress must not be lost.
     * Disable if the host application manages shutdown.
     *
     * @defaultValue true
     *
     * @remarks
     * The handlers are installed once per process, by the first started queue
     * that does not disable them, and they release the watcher locks of every
     * started queue in the process before calling `process.exit(0)` — forced
     * after `IMQ_SHUTDOWN_TIMEOUT` milliseconds, with exit code 1 if a lock could
     * not be released. Because they are process-wide, disabling this on one
     * instance does not prevent exit when another instance leaves it enabled.
     */
    handleSignals?: boolean;

    /**
     * Enables/disables verbose logging.
     *
     * @defaultValue false
     *
     * @remarks
     * Only informational tracing is gated by this. Connection lifecycle messages
     * and internal errors are always written to {@link IMQOptions.logger}.
     */
    verbose?: boolean;

    /**
     * Enables/disables extended verbose logging.
     *
     * @deprecated Never implemented — no code path reads this option, so setting
     * it produces no additional output whatsoever. Use {@link IMQOptions.verbose}
     * instead. Scheduled for removal in the next major.
     */
    verboseExtended?: boolean;
}

/**
 * Typed event map for a queue's `EventEmitter` base, giving compile-time
 * signatures for the only two events a queue emits.
 *
 * @remarks
 * The map is closed, so `emit`/`on` with any other event name is a type error —
 * there is no `connect`, `close`, `ready` or `drain` event on a queue.
 */
export interface EventMap {
    /**
     * Emitted for every message consumed from the queue, with the payload, the
     * message id, and the name of the queue that sent it.
     *
     * @remarks
     * Under {@link IMQOptions.safeDelivery} the value a listener **returns**
     * decides when the message counts as handled. Return a promise and the
     * message stays checked out until it settles, so a worker that dies
     * mid-handler leaves it behind to be re-queued. Return anything else and it
     * is released as the listener returns, which is all a synchronous handler
     * can offer — and is also how to opt out, by starting the work and
     * returning nothing.
     *
     * Every registered listener is consulted, and the message is released once
     * all the promises they returned have settled — settled, not fulfilled: a
     * handler that throws has still had its turn, and re-delivering on a
     * rejection would retry a poison message forever.
     */
    message: [data: JsonObject, id: string, from: string];
    /**
     * Emitted for background failures, with the error and the name of the
     * internal routine that caught it — a diagnostic label such as `OnMessage`,
     * `OnReadSafe` or `OnWatch`, not an error code.
     *
     * @remarks
     * Emitted only when at least one `error` listener is attached; otherwise the
     * error is logged and swallowed so a background routine cannot crash the
     * process. Errors are always written to {@link IMQOptions.logger} as well,
     * and emission is informational — the queue keeps running.
     */
    error: [error: Error, eventName: string];
}

/**
 * Constructor contract every queue adapter must satisfy: it takes the queue
 * name, optional partial options and an optional {@link IMQMode}, and yields an
 * {@link IMessageQueue}.
 *
 * {@link IMQ.create} resolves an adapter of this shape from the registered
 * vendor adapters and instantiates it.
 *
 * @remarks
 * The built-in adapters are registered through an explicit cast rather than
 * structural assignment, so do not expect a clean assignment from a concrete
 * queue class to this type.
 */
export type IMessageQueueConstructor = new (
    name: string,
    options?: Partial<IMQOptions>,
    mode?: IMQMode,
) => IMessageQueue;

/**
 * Contract every messaging queue implementation fulfils. Implement it to add a
 * transport of your own, or program against it to stay adapter-agnostic.
 *
 * A queue is an `EventEmitter` typed by {@link EventMap}, so it emits exactly two
 * events: `message`, with the payload, the message id and the sending queue's
 * name; and `error`, with the error and the name of the internal routine that
 * caught it. The `error` event fires only when a listener is attached — attach one
 * if background failures must be observed.
 *
 * @example
 * Implementing an adapter:
 * ```typescript
 * import {
 *     type IMessageQueue,
 *     type EventMap,
 *     type JsonObject,
 *     EventEmitter,
 * } from '@imqueue/core';
 * import { randomUUID } from 'node:crypto';
 *
 * class SomeMQAdapter extends EventEmitter<EventMap>
 *     implements IMessageQueue
 * {
 *     public async start(): Promise<SomeMQAdapter> {
 *         // ... implementation goes here
 *         return this;
 *     }
 *     public async stop(): Promise<SomeMQAdapter> {
 *         // ... implementation goes here
 *         return this;
 *     }
 *     public async send(
 *         toQueue: string,
 *         message: JsonObject,
 *         delay?: number,
 *     ): Promise<string> {
 *         const messageId = randomUUID();
 *         // ... implementation goes here
 *         return messageId;
 *     }
 *     public async subscribe(
 *         channel: string,
 *         handler: (data: JsonObject) => void,
 *     ): Promise<void> {
 *         // ... implementation goes here
 *     }
 *     public async unsubscribe(): Promise<void> {
 *         // ... implementation goes here
 *     }
 *     public async publish(
 *         data: JsonObject,
 *         toName?: string,
 *     ): Promise<void> {
 *         // ... implementation goes here
 *     }
 *     public async queueLength(): Promise<number> {
 *         // ... implementation goes here
 *         return 0;
 *     }
 *     public async clear(): Promise<SomeMQAdapter> {
 *         // ... implementation goes here
 *         return this;
 *     }
 *     public async destroy(): Promise<void> {
 *         // ... implementation goes here
 *     }
 * }
 * ```
 */
export interface IMessageQueue extends EventEmitter<EventMap> {
    /**
     * Starts the queue: opens its connections, joins watcher election and begins
     * consuming, so `message` events start arriving.
     *
     * @returns this queue instance
     * @throws TypeError when the queue was constructed without a name
     *
     * @remarks
     * A no-op when the queue is already started, and it may be called again
     * after {@link IMessageQueue.stop}. A reader is opened only in
     * {@link IMQMode.BOTH} or {@link IMQMode.WORKER} mode, so a publisher-only
     * queue never emits `message`. Unless
     * {@link IMQOptions.handleSignals} is disabled, this also installs
     * process-wide signal handlers.
     *
     * Required before {@link IMessageQueue.publish};
     * {@link IMessageQueue.send} starts the queue implicitly.
     */
    start(): Promise<IMessageQueue>;

    /**
     * Stops consuming, so no further `message` events fire.
     *
     * @returns this queue instance
     *
     * @remarks
     * A message the reader already took from the broker is handed to the
     * `message` listeners before it stops. Only the reader is torn down. The writer connection, the watcher lock and
     * the watcher/maintenance timers all stay active, and
     * {@link IMessageQueue.send} and {@link IMessageQueue.publish} keep working —
     * call {@link IMessageQueue.destroy} to release those. Safe to call when not
     * started, and {@link IMessageQueue.start} may be called again afterwards.
     */
    stop(): Promise<IMessageQueue>;

    /**
     * Sends a message to the specified queue with the given data.
     *
     * @param toQueue - name of the destination queue
     * @param message - message data to send
     * @param delay - if specified, the message becomes available in the target
     *        queue only after this many milliseconds. This is a minimum, not a
     *        schedule: the message is released by the watcher, either on a Redis
     *        expired-key notification or on the next
     *        {@link IMQOptions.watcherCheckDelay} poll, so availability may lag
     *        by up to that interval. A delay of `0` or `undefined` sends
     *        immediately.
     * @param errorHandler - callback invoked only when an internal error occurs
     *        during message send execution
     * @returns the identifier assigned to the message
     * @throws TypeError when the queue is in {@link IMQMode.WORKER}-only mode, or
     *         when a writer connection cannot be established
     *
     * @remarks
     * The returned promise resolves as soon as the write has been dispatched —
     * before the queue host confirms it, and long before the message is
     * consumed. The identifier is generated locally, so it is available even if
     * the write later fails. A resolved promise is therefore not evidence that
     * the message was enqueued: supply `errorHandler` to observe write failures,
     * which never reject.
     *
     * Starts the queue implicitly when it has not been started yet. Delivery is
     * at-least-once, so handlers must be idempotent.
     */
    send(
        toQueue: string,
        message: JsonObject,
        delay?: number,
        errorHandler?: (err: Error) => void,
    ): Promise<string>;

    /**
     * Subscribes to the pub/sub channel with the given name and registers a
     * handler for the data it delivers. The effective channel is
     * `<prefix>:<channel>`.
     *
     * @param channel - channel name within the queue's prefix namespace
     * @param handler - invoked with the parsed payload of each published message
     * @throws TypeError when no channel name is given, or when a different
     *         channel name is supplied while a subscription is already open — an
     *         instance supports exactly one channel until
     *         {@link IMessageQueue.unsubscribe} resets it
     *
     * @remarks
     * Calling this repeatedly with the same channel name adds another handler
     * rather than replacing the existing one, and all of them are invoked. The
     * subscription uses its own connection, so it does not require
     * {@link IMessageQueue.start}, and it is re-established automatically after a
     * reconnect.
     *
     * Payloads are always plain JSON — {@link IMQOptions.useGzip} does not apply
     * to pub/sub. Delivery is fire-and-forget: messages published while nobody is
     * subscribed are lost, unlike queued messages.
     */
    subscribe(
        channel: string,
        handler: (data: JsonObject) => void,
    ): Promise<void>;

    /**
     * Closes the subscription channel and drops every handler registered through
     * {@link IMessageQueue.subscribe}, resetting the instance so a later
     * subscription may use a different channel name.
     *
     * @remarks
     * A no-op when no subscription exists, and it never rejects — teardown
     * failures are only logged. There is no way to remove an individual handler.
     */
    unsubscribe(): Promise<void>;

    /**
     * Publishes data to the current queue channel
     *
     * If toName is specified, publishes to a pubsub with a different name. This
     * can be used to broadcast messages to other subscribers on different pubsub
     * channels. Different names must be in the same namespace (same imq prefix).
     *
     * @param data - data to publish as a channel message
     * @param toName - optional different pubsub name to publish to
     * @throws TypeError when the queue has no writer connection
     *
     * @remarks
     * Unlike {@link IMessageQueue.send}, this does not start the queue
     * implicitly — {@link IMessageQueue.start} must have completed first. The
     * payload is always plain JSON ({@link IMQOptions.useGzip} does not apply),
     * and pub/sub delivery is not persisted, so subscribers that are not
     * connected at publish time never receive the message.
     */
    publish(data: JsonObject, toName?: string): Promise<void>;

    /**
     * Releases this queue handle: removes all event listeners, stops the
     * maintenance timers, releases the watcher lock if held, disconnects the
     * reader, and drops this instance's reference to the shared writer.
     *
     * @remarks
     * The writer connection is shared per `host:port` within the process and
     * stays open while other started instances still reference it.
     *
     * Queue data is deliberately left intact, so destroying one handle never
     * discards messages still pending for other producers or consumers. Note that
     * removing all listeners also discards the caller's `message` and `error`
     * handlers, while {@link IMessageQueue.start} can revive the instance — so
     * re-register them if you restart it.
     */
    destroy(): Promise<void>;

    /**
     * Deletes this queue's pending messages — both the main list and the delayed
     * set for `<prefix>:<name>`.
     *
     * @returns this queue instance
     *
     * @remarks
     * Other queues in the namespace, the watcher lock, and messages currently
     * checked out to a worker under {@link IMQOptions.safeDelivery} are all
     * untouched — such a message returns to the queue if its worker dies or
     * overruns {@link IMQOptions.safeDeliveryTtl}, so this does not guarantee
     * the queue stays empty. A message is checked out for as long as its
     * handler runs, so that window is as long as your slowest handler.
     *
     * It never rejects: with no writer connection it silently does nothing, and
     * host failures are logged rather than raised, so success cannot be inferred
     * from a resolved promise.
     */
    clear(): Promise<IMessageQueue>;

    /**
     * Returns the number of messages currently waiting in this queue's main list.
     *
     * @returns count of messages waiting to be consumed
     *
     * @remarks
     * Delayed messages that are not yet due, and messages currently checked out
     * to a worker under {@link IMQOptions.safeDelivery}, are not counted — so
     * this is not the amount of outstanding work. Under safe delivery a message
     * is checked out for as long as its handler runs, so on a busy queue the
     * shortfall is roughly everything in flight, not a rounding error.
     *
     * Returns `0` when the queue has no writer connection, which makes
     * "disconnected" indistinguishable from "empty".
     */
    queueLength(): Promise<number>;
}
