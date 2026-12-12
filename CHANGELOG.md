# Changelog

Notable changes to `@imqueue/core`. Entries start with the first release whose
behavior changes needed a written record; earlier history is in the git log.

A released version absent from this file changed no behavior — it was a
documentation, CI or packaging-only release. Every release that changed what the
queue does has an entry.

This project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [3.13.0] - 2026-12-12

### Fixed

- **A message sent just before `destroy()` is no longer lost when the process
  exits.** `send()` resolves once a message is handed to the writer, not once
  the broker has it, and `destroy()` closed the writer without waiting. A
  process that destroys its queue and exits at once — `@imqueue/rpc`'s
  graceful drain does, right after answering the requests it held — lost an
  answer still in its socket: a large one, or any on a slow link. Its caller
  waited out its whole timeout. `destroy()` now waits until the broker has
  answered every write sent on the writer, for at most
  `IMQ_WRITE_FLUSH_TIMEOUT` (5 s by default), and says so in a warning when
  the wait runs out. `flush()`, on `RedisQueue` and `ClusteredRedisQueue`,
  waits the same way without destroying anything.

## [3.12.2] - 2026-12-11

### Fixed

- **A process no longer fails to start because one broker cannot be
  reached.** `ClusteredRedisQueue.start()` rejected when any one server
  failed to start, so a service starting while a broker was announced but
  not yet reachable — scaled out onto a node whose network was not up —
  exited with `Connection is closed`, and restarted into the same broker
  until it became reachable. It now rejects only when no server started.
- **A server that failed to start is started again.** Its connections came
  back through the reconnect path, but its start never finished — no
  watcher, never initialized — for the life of the process, whether it
  failed in `start()` or when joining. It is now retried
  with backoff, 1 s doubling to 30 s, until it starts, leaves the cluster,
  or the cluster is stopped or destroyed. A joining server is announced
  (`initialized`) once a retry starts it.

## [3.12.1] - 2026-12-05

### Fixed

- **Two watcher owners at once, for good, in the default mode.** An owner
  took the lock, and before its watcher connection appeared in the client
  list another queue's check found "locked, no watcher", deleted the lock
  and took it too. Neither checked again, so both kept watching until a
  restart: every maintenance pass ran twice (atomic steps, so no message
  was delivered twice). The lock's value now names its owner's process,
  and a check judges it from a client list asked for after reading the
  lock: one whose owner is gone is taken at once; one whose owner is
  connected is left alone while that owner opens its watcher, and taken
  after three checks in a row with no watcher; one naming nobody, as an
  older version writes it, after two. Every take is a compare-and-set on
  the value judged, never a delete. An owner reads the lock once per check
  and steps down when it no longer holds its value, so an older queue that
  takes the lock leaves one owner, not two. Commands per check, measured
  with two processes on a local Redis 7: a non-owner 2 before and 2 after
  (`CLIENT LIST`, `EVALSHA`); the owner 4 before, 5 after (one `GET`).
  Recovery from a dead owner is as fast as before; from a dead owner of an
  older version it takes one check more. `'key'` mode is unchanged.
- **A lock taken but not yet owned is released on `destroy()`**, and on a
  shutdown signal: a queue destroyed while its watcher was starting left
  the lock behind.
- **A second take of the watcher by one queue joins the first**, rather
  than opening a second watcher connection: two `start()` calls at once,
  or a check after `stop()` and `start()`, could each open one.
- **A queue that stepped down does not reconnect its old watcher**, which
  would have listed a watcher that nobody owned.

## [3.12.0] - 2026-12-04

### Changed

- **ioredis 6.** The dependency moves from `^5.11.1` to `^6.1.1`. Every
  connection the queue opens sets `protocol: 2`, so it speaks RESP2 as with
  ioredis 5, rather than ioredis 6's default `HELLO 3`; the commands sent
  on connect, send, read, subscribe and stop are the same set as before.
  `tlsFingerprint` also accepts a TLS profile name, which ioredis 6 allows
  in a client's `tls` option, so code that fingerprints a client's own
  options keeps compiling.

## [3.11.0] - 2026-12-04

### Added

- **`UDPClusterManager` takes `workerExecArgv`**, the Node.js options its
  worker thread starts with. Unset, the worker inherits the parent's options,
  as before; `[]` starts it with none, so a preload the process was started
  with (a tracing kit, for instance) is not loaded a second time inside a
  thread that needs only `node:dgram`.
- **Queues take `readBatchSize`.** Without safe delivery, a queue may take up to n
  waiting messages in one `BLMPOP` instead of one per `BRPOP`. Defaults
  to 1, which reads exactly as before. Falls back to `BRPOP`, with one
  warning, on a broker older than Redis 7.0.
- **Queues take `watcherPresence`.** `'key'` keeps the watcher by a lock with an
  expiry and judges safe-delivery leases by their owner's alive key, so no
  `CLIENT LIST` is read in a fleet of `'key'` queues. Defaults to
  `'clients'`, today's behavior. Both modes and older versions can share a
  prefix.

## [3.10.2] - 2026-11-30

### Fixed

- **`stop()` no longer loses a message the broker already handed the
  reader.** It dropped the reader's socket at once. A reader blocked in
  `BRPOP` or `BLMOVE` whose message the broker had just popped and written
  to the socket lost it with the socket: a request nobody answered, its
  caller waiting out its whole timeout. Every graceful shutdown goes through
  `stop()` — `@imqueue/rpc` stops the queue on `SIGTERM` — so each
  scale-down or rollout could drop requests in flight. Now `stop()` drains
  the reader first, as a broker removed from a cluster already was: the
  reader is released by `CLIENT UNBLOCK` sent on the writer, what it already
  took reaches the `message` listeners, and only then is the socket dropped.
  The wait is bounded by `IMQ_CONNECTION_QUIT_TIMEOUT` (1 s by default) and
  never rejects. A stopped queue reads again when started, as before.

## [3.10.1] - 2026-11-30

### Fixed

- **A broker joining a large fleet is no longer flooded with client lists.**
  Every queue asked the broker for its whole client list (`CLIENT LIST`) on
  start, to see whether the prefix had a watcher, whatever its options. When
  a broker joined a fleet of about 2,000 connections, every queue of every
  process asked it at once: 960 MB of answers were queued on the new broker
  within 25 seconds, past its `maxmemory`, and it refused every write for a
  minute. Queues of one process sharing a writer that ask at the same moment
  now share one answer (the watcher count, the safe-delivery sweep and the
  cleanup pass alike), and the new `watcher: false` option lets a queue that
  sends no delayed message and uses no safe delivery skip the watcher
  entirely: it never asks, never hosts the watcher and runs no watcher check.
  The option defaults to on, so nothing changes for a queue that does not set
  it.

## [3.10.0] - 2026-11-28

### Changed

- **A broker that announces `down` is no longer dropped with the messages it
  still holds.** A `down` announcement removed the broker at once, reading
  and writing connections together, so whatever was queued on it — requests
  no consumer had taken yet, replies their callers had not read, delayed
  messages — went with it. That made every broker scale-in a loss, although
  consumers read from every broker and a broker would empty itself once
  producers stopped sending to it. Now a `down` reports the broker as
  leaving (`ServerRemoval.leaving`): `ClusteredRedisQueue` stops routing
  `send()` and `publish()` to it at once, keeps its reader and subscriptions,
  and PINGs it as it does a broker whose announcements lapsed, dropping it
  — drained first, as before — the first time it does not answer. A broker
  shutting down stops answering at once, so it is still gone within about
  three seconds; one that announces `down` while it goes on serving is read
  until it is empty and stops. A leaving broker is still used where every
  other broker is down, since it is serving and its consumers still read it,
  and an `up` after a `down` puts it back in routing, with the UDP alive
  check on or off. A removal carrying neither `lapsed` nor `leaving` still
  removes the server at once, so cluster managers of your own behave as
  before. Messages a leaving broker holds when it stops answering are still
  lost; announcing `down` well before shutdown is the broker's side of the
  change.

## [3.9.1] - 2026-11-28

### Fixed

- **A `UDPClusterManager` cut a graceful drain short by signalling the process
  a second time.** On `SIGTERM`, `SIGINT` or `SIGABRT` the manager stops its
  UDP workers and then raises the signal again, to restore the default
  termination that its own handler switched off. That only terminates the
  process when nothing else listens for the signal. With another listener
  attached — `@imqueue/rpc`'s drain, say — the default handler stays off, so
  the re-raise terminated nothing and instead delivered that listener a
  second signal nobody sent, milliseconds after the first. The drain took it
  for the operator forcing an exit, logged `SIGTERM received during drain,
  exiting immediately`, and dropped the requests still in flight, whose
  callers then waited out their call timeout. One `SIGTERM` from a scale-down
  was enough. Now the signal is raised again only when no listener for it is
  left once the workers have stopped, so a host with its own handler receives
  each signal once. A process where the manager's handler is the only one
  still terminates on the signal, as before, and so does one whose other
  listeners were registered with `once`, since those have consumed
  themselves by the time the manager would re-raise.

## [3.9.0] - 2026-11-26

### Changed

- **A clustered `publish()` goes to one broker of the fleet, not to every
  broker.** `subscribe()` already opens the channel on every broker,
  including brokers that join later, so an event published on any one of them
  reaches every subscriber. Publishing on all of them put the whole pub/sub
  stream on every broker — adding brokers took no pub/sub load off the others
  — and ran every subscriber's handler once per broker. Now the broker is
  picked by health-aware round-robin, as for `send()`: publishes spread across
  the fleet, and each subscriber receives an event once. A broker that was
  just discovered is not picked until it has been known for
  `publishSettleTime`, so that subscribers have had time to discover it and
  subscribe on it; when no broker is that old, any ready one is used. A
  publish that fails on its broker is retried once on another ready broker
  before the call rejects, and a broker whose publishes fail is reported once,
  on entering that state. Brokers listed in a static `cluster` are settled from
  the start. An empty cluster still resolves without publishing and logs
  `knownServers=0`.

  An event now reaches only the subscribers subscribed on the broker it went
  to, so a subscriber that has just started, or whose subscription on that
  broker is still being retried, can miss one that a fan-out would have
  delivered through another broker. A fleet whose subscribers do not each hold
  every broker — a single-host queue, or a cluster manager limited to part of
  the fleet — keeps the old behavior with `publishFanOut: true` on the
  publisher.

### Added

- **`IMQOptions.publishSettleTime`**, how long (ms) a clustered queue must
  have known a discovered broker before a publish prefers it. Defaults to
  `IMQ_PUBLISH_SETTLE_TIME`, or 7000: the UDP announcement interval (1 s) plus
  the default `aliveTimeoutCorrection` (5 s), plus one interval for the
  subscription.
- **`IMQOptions.publishFanOut`**, which makes a clustered `publish()` write
  every event to every broker, as before.

## [3.8.0] - 2026-11-24

### Fixed

- **A broker kept after its announcements lapsed was never checked again, so
  one that later hung stayed in routing until the process restarted.** Since
  3.7.0 a server whose UDP announcements lapse is kept while it answers a
  PING. But the cluster manager reports a lapse once and arms no further
  liveness check, so nothing looked at a kept server again: if its
  announcements never resumed and the broker then stopped answering — its
  connection open and nothing coming back, as with a frozen or partitioned
  host — it kept its share of round-robin and every call routed to it timed
  out. Measured with two brokers at 50 calls/s, one kept and then frozen for
  25 s: 822 calls timed out, and the broker was never removed. Now a kept
  server is asked again at the interval it announced itself at (one second
  by default, never less), for as long as its announcements stay away, and is
  drained and removed the first time it does not answer within
  `IMQ_LAPSED_ANSWER_TIMEOUT`. The same run lost 93 calls, those already sent
  to the broker before it was removed 3 s after it froze. The check stops when
  the server's announcements resume, when it is removed, and on `destroy()`;
  nothing is scheduled for a server whose announcements never lapsed.

  A lapse means the announcements did not arrive — lost on the network, or
  not sent by the announcer — not that the receiving process was busy:
  holding a service's event loop for 10 s, and stopping its whole process for
  10 s, both kept their brokers with no lapse, since announcements are
  received on the UDP worker thread and datagrams already buffered renew the
  server before its expiry is acted on.

### Added

- **`IServerInput.timeout`**, how long a server may go unheard, in
  milliseconds, as announced to a discovering cluster manager.
  `UDPClusterManager` sets it from the announcement's interval, static
  `cluster` entries leave it out, and a clustered queue re-checks a server
  kept after its announcements lapsed at that interval (never less than one
  second, and one second where it is missing).

### Changed

- **The UDP cluster manager tells a cluster when a server it already has
  announces itself again after a lapse.** Repeat announcements of a known
  server were all withheld from the cluster, so a cluster that kept a lapsed
  server could not learn that its announcements had resumed. With the alive
  check on, the first announcement the manager hears from a server — after a
  lapse, or at all — now reaches the cluster's `add()` even where the cluster
  already has that server; later ones are withheld as before. `add()` is
  idempotent, so a custom cluster sees one extra call per resumption (and one
  at start for a server it was configured with) and nothing else changes.

## [3.7.0] - 2026-11-22

### Fixed

- **A broker whose heartbeats lapsed was dropped while its connections were
  healthy, and the replies it had already delivered were lost.** The UDP
  cluster manager removes a server once it misses its heartbeats for the
  check's timeout. A lapse means only that the announcements did not arrive —
  lost on the network, or not sent by the announcer — not that the broker is
  gone, and the removal destroyed the server's queue at once: its listeners went
  before its reader was disconnected, so a reply already read was dropped and
  its caller waited out its whole timeout. Now a server removed for lapsed
  heartbeats is asked first; one that answers within
  `IMQ_LAPSED_ANSWER_TIMEOUT` (2 s) is kept. One that does not is drained
  before it is destroyed: its blocked read is unblocked, and what it already
  read is handed on before its listeners go.

### Added

- **`IMQ_LAPSED_ANSWER_TIMEOUT`**, how long a server whose heartbeats lapsed
  has to answer before it is removed, in milliseconds (default 2000).
- **`ServerRemoval`**, the optional second argument of a cluster's
  `remove()`: `{ lapsed: true }` where the removal is for missed heartbeats
  rather than a server that said it was leaving.

## [3.6.0] - 2026-11-12

### Added

- **zstd for large messages, `compressAbove`.** A queue message whose JSON is
  longer than `compressAbove` characters (or `IMQ_COMPRESS_ABOVE`, when the
  option is not given) is written zstd-compressed at the fastest level, as
  base64 behind a one-character mark. Smaller messages are written as before.
  Off by default. Measured on a real 4.6 MB message: 293 KB on the wire for
  about 3 ms of extra CPU, where `useGzip` gave 491 KB for about 19 ms, and
  gzip's binary string grows by about half again as it is written as UTF-8.

### Changed

- **Every queue reads plain, gzipped and zstd messages, whatever its own
  settings.** The format is told apart by the first character, so producer and
  consumer no longer have to agree on `useGzip`, and a fleet can turn
  compression on one writer at a time once every reader runs this version.
  Writing is unchanged unless `compressAbove` is set.

## [3.5.4] - 2026-10-07

### Fixed

- **After the watcher's connection was replaced, delayed messages were released
  up to `watcherCheckDelay` late for the life of the process.** The pattern
  subscription to expiry events and the `pmessage` handler that moves a due
  message onto its queue belong to the connection, not to the queue. A
  reconnect opened a new watcher connection and stopped there: `connect()`
  handed it to `initWatcher()`, which counted the watchers on the broker, found
  the new connection itself, and returned before `watch()` ran. Every other
  process saw the same live watcher and took nothing over, so the fleet fell
  back to the periodic check — 1 s delays measured at up to 5.9 s — until the
  owning process restarted. Nothing was lost and nothing was logged, which is
  what kept it out of sight.

  Any reconnect of that one connection did it, not only a broker restart: a
  dropped socket, a proxy closing idle connections, a `CLIENT KILL`. A broker
  restart additionally discarded a `notify-keyspace-events` value the queue had
  set at runtime, and nothing set it again.

  The owner now re-arms the watcher on a reconnect — subscription, handler and
  keyspace-event flags — from both the writer and the watcher reconnect,
  because `watch()` needs both connections and after an outage they come back
  in either order. `watch()` already refuses to arm the same connection twice,
  so whichever arrives second arms it once. A queue that does not own the
  watcher is unchanged. Re-applying the flags issues `CONFIG GET` again, and
  `CONFIG SET` only when a flag is missing; where `CONFIG` is not permitted this
  logs the same `events config error` line as at start-up.

## [3.5.3] - 2026-09-18

### Fixed

- **A joining host whose first subscription attempt failed stayed silent for the
  life of the process.** `RedisQueue.subscribe()` records a handler only after
  the subscribe resolves, so a first failure left that host's handler list
  empty — and the connection layer's own reconnect replays from that list, so it
  restored a socket that was connected, `ready` and subscribed to nothing.
  Nothing brought the host back: the joining catch-up's rejection was swallowed,
  `start()` fans out startup only, a re-announced address is recognised as a
  known server and skipped, and no event reported the failure. A service that
  subscribes once at start-up never registers again, so the promise of repair
  "on a later registration" never came due. `send()` was unaffected throughout,
  which is what made it hard to see.

  The join now retries the subscription leg with capped exponential backoff,
  cancelled when the host leaves the cluster or the cluster is destroyed, on an
  unref'd timer so a host that never returns cannot hold the process open. Only
  that leg is retried: a failed `start()` is already retryable through an
  explicit `start()`, and retrying it here would poll a connection object the
  reconnect path owns. Retrying is safe because catch-up reads the cluster-owned
  installed count inside the per-host chain and installs only the missing
  suffix, so it cannot reinstall a handler that already landed.

  A host that becomes usable only through a retry is announced as `initialized`
  once its startup has also succeeded and while it is still a member. Sends
  parked waiting for a usable server wait on that event, so without it they
  would time out against a cluster that had recovered.

- **A cluster member that refused a live registration stayed silent as well.**
  The retry above covered a joining host only. `subscribe()` on a cluster that
  already has members — the only route a statically configured cluster ever
  takes, since its hosts are added without a catch-up — installed the handler on
  each member, and where one refused it recorded nothing and nothing asked
  again. The call rejected, but a rejected `subscribe()` cannot be repeated
  without registering a duplicate, so the application had no repair of its own.
  A member that refuses a registration is now retried by the same
  capped-backoff catch-up as a joining host, under the same cancellation rules.
  The call still rejects, so the caller learns that a host was unreachable when
  it subscribed; it no longer means that host stays unsubscribed.

- **A subscription handler could be attached twice to the same connection,
  delivering every message twice.** `connect()` binds a connection before it
  awaits it and returns that same object to any concurrent caller, so a
  `subscribe()` racing a reconnect attached its handler to a connection whose
  restore had not yet run; the restore then re-attached every remembered
  handler, including that one. Reachable before this release by a live
  `subscribe()` during a reconnect; the retry above made it likely, which is how
  it was found. `restoreSubscription()` now reconciles the connection's listeners
  to exactly the remembered handlers instead of appending to them.

## [3.5.2] - 2026-09-14

The clustered subscription changes below are **patch-level bug fixes**: they
restore additive subscription replay and close lifecycle races without adding a
public API.

### Added

- **Integration specs covering clustered subscription against a real broker**,
  in `test/integration/clusterSubscription.spec.ts`. Unit mocks verify call
  ordering and simulated delivery; these additionally verify Redis subscription
  acknowledgments and actual deliveries. Unlike the TLS specs they do not stand
  up their own server: they use an ambient one at `REDIS_HOST`/`REDIS_PORT` (default
  `127.0.0.1:6379`) and skip, with a reason, when none answers. `npm test` does
  not run them.

### Changed

- **Clustered subscribe()/unsubscribe() now serialise per host.** A call can
  block behind an earlier subscription operation on that host that never
  settles. Different hosts proceed independently. Rejected registrations remain
  remembered and may have succeeded on some hosts; **subscribe() is not
  retryable**. Repeating it adds another registration, including on future
  hosts. To rebuild a known set, await unsubscribe() and register that set again.
  Function-identity deduplication would break deliberate additive registrations;
  rolling back a partial fan-out would require tearing down working subscribers.

- **Clustered destroy() clears routing membership and subscription state
  synchronously.** Queued work cannot reopen a destroyed host. Teardown bypasses
  subscription chains so a wedged operation cannot hold it up. Concurrent callers
  await the same teardown (including manager removal) and observe the same
  AggregateError if it fails. Every independent host teardown and manager removal
  is attempted even if others fail. A later destroy() retries only failed tasks;
  successful cleanup is not repeated. Discovery admission closes synchronously
  and stays closed during and after teardown, including retries. A `send()`
  already parked waiting for the first server is rejected as teardown begins,
  rather than waiting out `IMQ_SEND_INIT_TIMEOUT` on a timer that keeps the
  process alive; `send()` and `subscribe()` on a destroyed instance are
  rejected outright instead of stalling or repopulating the cleared state.
  Destroyed instances must not be reused.

- **`ClusteredRedisQueue.subscribe()` now rejects a bad channel on an empty
  cluster, where it used to resolve.** Validation lived in the underlying
  queues, so with no servers yet there was nothing to raise it: a second
  channel name, or an empty one, resolved and left the remembered subscription
  naming a channel nothing was subscribed to. The cluster now applies the same
  two checks itself, with the same messages the underlying queue uses, before
  touching any state. An empty cluster is the normal starting point for
  membership discovered at runtime, so a caller that registers before the first
  server arrives will see an error it previously did not.

### Fixed

- **A clustered queue gave a server that joined later only the last-registered
  subscription handler, silencing every other handler on that host.**
  `ClusteredRedisQueue` remembered one `{ channel, handler }` pair, so each
  `subscribe()` overwrote the previous one. Handlers were still forwarded to the
  hosts already known, which is why this stayed invisible while cluster
  membership was stable — but a host added afterwards (a broker replaced, or
  discovery completing after the calls at start-up) was subscribed with the
  **last** handler alone. With one handler carrying business events and another
  carrying cache invalidation, a host could serve the second and silently drop
  the first: the socket stays subscribed, the publisher still sees a subscriber
  and RPC is unaffected, so nothing surfaces the loss.

  Every registration is now remembered and installed, in registration order,
  including the same function registered twice — `subscribe()` remains additive
  as documented.

  Live registration and joining-host catch-up share a serialised operation per
  host. Each run reads a cluster-owned per-host installation count and installs
  the remaining registrations, advancing only after success. Direct host
  registrations do not count towards cluster progress. Cluster unsubscribe
  resets that count inside the same chain, including after a rejected teardown.
  Overlapping runs do not duplicate a cluster registration within an
  uninterrupted subscription. This is not an unconditional exactly-once delivery
  guarantee: deliberate repeated registrations still invoke twice, publication
  across hosts can deliver more than once, and unsubscribe/replacement can cause
  a temporary installation that teardown removes before catch-up reinstalls it.

  A host dropped mid-catch-up receives no further installations and is not
  announced as initialized. Two kinds of `info` line report the ordinal and
  channel of each registration, and how many handlers a catch-up run installed. The verbose
  `Initializing queue with state` line has been removed.

- **A server that failed to start while joining could take the process down.**
  Its background initialization now observes rejection, preventing an unhandled
  rejection and process exit. Startup and subscription catch-up run independently:
  a failed or stalled start does not block pub/sub, preserving the documented
  ability to subscribe without start(). Joining hosts still start automatically
  in a started cluster; later subscribe() calls do not retry startup. Deferred
  joining-host startup and cluster start() share pending startup per host, so
  they cannot start that host concurrently. Settled startup is released so an
  explicit later start() can retry.

## [3.5.0] - 2026-09-01

### Added

- **TLS on connections to the redis broker.** A new `tls` option encrypts every
  connection a queue opens — reader, writer, watcher and subscription alike.
  Pass `true` for Node's defaults, or an object handed to `tls.connect()` as
  given, so a private CA (`ca`) and mutual TLS (`cert`/`key`) both work. The
  option was previously accepted by the type system and dropped on the way to
  the client, which meant the bus could not be encrypted at all.

  Cluster entries may carry their own `tls`, overriding the cluster-wide one
  for that server alone; an entry that omits it falls back to the top level.
  Per-entry `username` and `password` are still ignored, exactly as before —
  honouring them would change what an existing cluster authenticates with, and
  that has nothing to do with this feature.

  With `tls` left unset the environment is consulted — `IMQ_REDIS_TLS`,
  `IMQ_REDIS_TLS_CA_FILE`, `IMQ_REDIS_TLS_CERT_FILE`, `IMQ_REDIS_TLS_KEY_FILE`,
  `IMQ_REDIS_TLS_KEY_PASSPHRASE`, `IMQ_REDIS_TLS_SERVERNAME` and
  `IMQ_REDIS_TLS_REJECT_UNAUTHORIZED` — so a deployment can encrypt a fleet
  without a code change. Certificate files are read as the queue is
  constructed, and an unreadable one throws: an unmounted secret stops the
  process rather than leaving it talking to the broker in the clear. Passing
  `tls` explicitly always wins, `tls: false` included, and
  `rejectUnauthorized: false` is warned about because it leaves a connection
  encrypted but unauthenticated.

  This covers the queue's own connections. `UDPClusterManager` announcements
  remain unauthenticated UDP broadcast and are unaffected.

- **Integration specs covering TLS against a real broker**, in
  `test/integration/`, run by `npm run test-integration`. They stand up a
  throwaway TLS-only redis and assert what a mocked `ioredis` cannot: that the
  handshake completes and is verified, that a message crosses it, that the
  connection pool keeps differing TLS configurations apart, and that plaintext,
  an unverifiable certificate and a wrong server name are all refused rather
  than downgraded. They skip themselves, with a reason, wherever
  `redis-server` and `openssl` are not both available, so a checkout without
  redis still passes. `npm test` now globs `test/unit` and does not run them.

### Changed

- **Nothing changes for a queue that does not use TLS.** The option is absent
  from `options` unless it was configured, the connection pool key stays the
  plain `host:port`, the redis client is handed no `tls` option, and no new
  warning is emitted. The only added work on that path is one environment
  lookup per queue construction, about a microsecond, and nothing at all per
  message. This is covered by its own group of specs rather than left as a
  claim.

- **A connection failure no longer takes the process down during teardown.**
  This is a behaviour change for everyone, not only TLS users: a socket that
  reported a second failure after the one that closed it used to reach an
  `error` with no listener and terminate the process. Such a process now stays
  up, and the failure is still logged and emitted as it always was. Nothing
  that previously succeeded behaves differently; a crash becomes a log line.

- **Shared writer and watcher connections are now keyed by TLS configuration as
  well as by `host:port`.** These connections are shared per server within a
  process; queues reaching one server under different TLS configurations now get
  separate connections, so a queue that asked for encryption can never be handed
  a plaintext socket another queue opened first, nor the reverse. Configurations
  equal by value still share, and the public `redisKey` still reports the plain
  `host:port` address.

### Fixed

- **A failed connection could crash the process as it was being torn down.**
  The redis client guards its socket with a one-shot `error` listener, which
  the failure that brings the connection down spends. A socket that goes on to
  report a second failure — a rejected TLS handshake is answered by an alert
  that arrives after the rejection itself — then reached a socket with nothing
  attached, and the unhandled `error` took the process with it. The queue now
  installs a durable listener on the socket when a connection first fails and
  again before teardown, and `destroyChannel` no longer strips the client's
  own `error` handler before writing its `QUIT`.

  Reachable without TLS in principle, but TLS is what makes it ordinary: a
  service started against a broker it cannot verify would reject `start()` and
  then die inside `destroy()` rather than reporting the misconfiguration.

## [3.4.3] - 2026-08-30

### Changed

- **`safeDeliveryTtl` is now the longest a message may be worked on**, and its
  default moves from `5000` to `300000`. It used to be a hand-off recovery
  deadline, which meant it bounded nothing that mattered: the key was deleted at
  dispatch, so it never covered processing at all. It now bounds processing,
  which is the only thing that recovers a message from a worker that is alive,
  connected and serving other messages while one handler has wedged on this one.
  Liveness cannot see that case, and restarting an otherwise healthy process is
  not a recovery strategy.

  Set it to the longest a handler in this system can legitimately take, with
  headroom — a slow upstream is the usual reason for a large value, such as a
  data vendor with no job API or screen-scraping behind an HTTP call. Too low
  and a message is reclaimed from a worker still legitimately working on it.

  The default rose because the meaning changed: 5000 was a sane hand-off
  deadline and is a poor processing budget.

- **The maintenance sweep now runs on `watcherCheckDelay`** (5000 ms by
  default) rather than on `safeDeliveryTtl`. How long a message may be worked on
  and how often the watcher looks for abandoned ones are different questions,
  and tying them would make a crashed worker's message wait out a budget meant
  for a live one. `watcherCheckDelay` is therefore the worst-case latency for a
  crashed worker's message coming back; with the watcher check disabled the
  sweep falls back to `safeDeliveryTtl`.

- **The reader's blocking pop is half `safeDeliveryTtl` capped at 5000 ms.** A
  lease deadline is stamped before the pop that fills the key, so an uncapped
  wait would hand a message a sizeable part of its budget already spent. At the
  old defaults both of these resolve to exactly what they were.

- The safe-delivery changes above alter meanings and defaults only —
  `safeDelivery`, `safeDeliveryTtl` and `watcherCheckDelay` are the same three
  options they were.

### Fixed

- **`safeDelivery` lost a message when a worker died mid-handler.** It released
  the message's worker key the instant the message was dispatched to the
  `message` listener, so a worker killed while its handler was still running
  took that message with it and nothing brought it back — the option guaranteed
  the hand-off while its name and documentation promised guaranteed delivery.
  The key is now held until the listener has finished with the message.

  **A listener says it has finished by what it returns.** Return a promise and
  the message stays checked out until it settles; return anything else and it is
  released as the listener returns. Every registered listener is consulted, and
  the message is released once all the promises they returned have settled —
  settled, not fulfilled, because a handler that threw has still had its turn
  and re-delivering on a rejection would retry a poison message forever.

  Nothing needs changing to get this: a listener that already returns a promise
  — as `@imqueue/rpc` and `@imqueue/job` both do — is covered as it stands, and
  a synchronous listener behaves exactly as it did.

  A message that cannot be unpacked releases its lease rather than coming back
  on every sweep.

- **A dead worker's message is recovered by asking the broker, not a clock.**
  The worker key now carries the identity of the process that took it, and the
  watcher reclaims it once that process has left `CLIENT LIST` — detected as
  fast as the socket closes, and needing nothing renewed to keep a live lease
  alive. Reconnecting workers get one sweep of grace, mirroring what the cleanup
  pass already gave them, so a reconnect backoff does not cost a duplicate. If
  the client list cannot be read at all, liveness is unknown and a lease is left
  to its budget rather than guessed at.

### Keeping the old behaviour

Release-at-dispatch is still available per listener, and exactly: **do not
return the handler's promise.**

```typescript
// held until the handler finishes — the fix
queue.on('message', async message => { await handle(message); });

// released at dispatch, bit-for-bit the old behaviour
queue.on('message', message => { void handle(message); });
```

Note that `safeDeliveryTtl` is not the lever for this. It never bounded a
dispatched message's lifetime before — the key was already deleted — and it does
not bound one now, so no value of it reproduces the old behaviour.

### Notes for upgrading

- A synchronous listener needs no change.
- A listener returning a promise now holds its message for the life of that
  promise, bounded by `safeDeliveryTtl`. Check that budget is above your slowest
  handler, since the default of five minutes is a guess about your workload and
  nothing else.
- Messages that used to vanish when a worker died now come back, so a handler
  that was quietly getting away with not being idempotent will start seeing
  repeats. Delivery was documented as at-least-once throughout; this makes the
  implementation match.
- Worker keys written by 3.x carry no owner and are still honoured by their
  deadline, so a rolling upgrade does not strand them. New keys put the owner
  *before* the deadline, so a 3.x watcher still reads the queue off the front
  and a number off the end rather than parsing garbage. While a 3.x watcher is
  the elected one it will still reclaim 4.x leases on that deadline, so expect
  duplicates for the length of the upgrade and finish it promptly.
- No new redis traffic and no new timers: the maintenance tick already read
  `CLIENT LIST` for the cleanup pass and lease recovery shares that one read.
  Nothing is renewed, polled or scheduled per message — a heartbeat would prove
  only that the event loop is free, not that work is progressing, and so would
  reclaim exactly when a worker is busiest.

## [3.4.0] - 2026-08-20

### Added

- **Silent failures of the transport are now reported without `verbose`.** Every
  line below is written through the configured logger, carries the queue,
  channel or host it is about and never the message payload, the arguments, a
  redis key or an error text. Nothing is scheduled and no timer is added.

  - A write to redis rejected inside `send()` — the caller already holds the
    message id and gets no rejection, so this was observable only through the
    optional `errorHandler`, which most callers do not pass. Reported as a
    failure episode per queue instance: the first rejected write is logged
    with its operation, message id and code, further rejections are only
    counted, and the first successful write logs the recovery together with
    that count. A failure a redis client delivers twice — through both its
    command callback and its returned promise — is counted once, while
    `errorHandler` keeps being invoked per delivery, exactly as before.
  - Safe reading of a queue ending on anything other than a planned stop,
    reconnect or destroy. A planned stop stays quiet, as before.
  - A failure of the periodic watcher-existence check itself; the failures of
    delayed-message processing and of watcher initialization were already
    logged and are not duplicated.
  - A subscription being established and being restored after a reconnect, and
    a failed reconnection attempt — the absence of the restore line after a
    reconnect is what makes a lost subscription provable.
  - Safe-delivery maintenance disabling itself for good when the writer
    connection is gone.
  - Messages of expired worker leases being re-queued — aggregated per
    processing pass into one line per destination queue with a count — and a
    worker key that could not be deleted: the two causes of a duplicate
    delivery.
  - Keys removed by the built-in cleanup, with the number of candidates and the
    number actually deleted.
  - A publish whose channel has no subscribers, on entering that state, and, in
    a clustered queue, a publish with no server to publish to at all.
  - In a clustered queue: round-robin having no available instance left, and a
    joining server failing to start or to subscribe, with the host and the
    phase.

  No control flow, return value, redis round-trip or timer was altered, and no
  new public API was added. One deliberate difference: the line reporting a
  worker key that could not be deleted is now written through a contained
  writer, so a logger which itself throws can no longer surface that throw as
  an unhandled rejection — every line of this change is required to be unable
  to influence queue behaviour.

  A failure code is never taken from the error as it is: only an allow-listed
  code is printed — an `IMQ_`-prefixed framework code, a system `E…` code, a
  small integer, a known redis reply code (`WRONGTYPE`, `NOSCRIPT`,
  `LOADING`, …) or one of a few known redis-client failure messages mapped to
  codes of our own. Everything else, including the error's message, stack and
  class name, is reported as `unknown`.

## [3.3.3] - 2026-08-18

### Fixed

- **Starting a queue overwrote the redis keyspace-notification configuration.**
  `notify-keyspace-events` is a server-global setting, and the watcher owner set
  it to the literal `Ex` on every connection establishment. Any other flag —
  enabled by an operator through a config file or by other code sharing the same
  redis — was silently dropped, breaking every consumer that relied on it, and
  coming back after each reconnect.

  The current value is now read first, only the missing `E`/`x` flags are
  appended, and `CONFIG SET` is skipped entirely when the configuration already
  suffices. `A` is recognised as covering `x`, so a server on `AK` only gains
  `E`. When `CONFIG` is unavailable (e.g. AWS ElastiCache) the read fails and
  the configuration is left untouched — enable `notify-keyspace-events` out of
  band there, as before.

## [3.3.0] - 2026-07-28

### Fixed

- **One transient sweep failure permanently disabled safe-delivery lease
  recovery and the cleanup sweep.** `processWatch()` cleared `safeCheckInterval`
  in its catch block, while `watch()` re-arms that interval only once per
  watcher connection, guarded by a `__ready__` flag the teardown did not reset.
  A single network blip, `CLUSTERDOWN` or slow failover therefore disabled both
  for that connection's whole lifetime.

  Nothing looked broken when it happened: the queue kept accepting and
  delivering messages, and only messages abandoned by dead workers quietly
  stopped coming back. Recovery needed the watcher connection replaced, or
  another instance winning the lock.

  A failed sweep now abandons only that sweep, and the next tick retries. The
  legitimate teardowns are unchanged — `runSafeCheck()` still clears the
  interval when the writer is gone, and `destroy()` clears it on shutdown.

- **The `./debug` export subpath could never resolve.** It pointed at
  `./debug.d.ts` and `./debug.js`, neither of which exists in the repository or
  in any published tarball, and nothing in core, rpc or the website imports it.
  Removed. Not a breaking change: resolving it failed before with
  `MODULE_NOT_FOUND` and fails now with `ERR_PACKAGE_PATH_NOT_EXPORTED`, so
  nothing that worked stops working — only the error code differs.

### Deprecated

- **`IMessage.delay` and `IMQOptions.verboseExtended` are inert, and now say
  so.** `send()` builds the wire packet as `{ id, message, from }` and
  `process()` reads back the same three, so `IMessage.delay` is never written
  and never read — a delay lives in the delayed sorted set, not in the envelope.
  Nothing anywhere reads `IMQOptions.verboseExtended`, so setting it produces no
  extra output at all, though the published reference claimed it enabled
  extended verbose logging.

  Deprecated rather than removed because removal is type-level breaking, and
  inconsistently so: an inline object literal at the call site would stop
  compiling while the same option in an inferred config variable would not, so
  two users with identical intent would get different outcomes from one update.
  Both go in the next major.

## [3.2.4] - 2026-07-26

### Fixed

- **A destroyed queue could swallow one message addressed to the next owner of
  its queue name.** The reader is the only channel issuing blocking reads
  (`BRPOP`/`BLMOVE` with an infinite timeout), and redis cannot process a `QUIT`
  while one is in flight. The graceful quit therefore never completed, and the
  connection stayed a *registered consumer* of the queue until the
  `IMQ_CONNECTION_QUIT_TIMEOUT` grace period expired — outliving `destroy()`.
  Any message pushed to that key in the meantime went to the dead reader, whose
  read loop was already torn down, and was dropped with no error anywhere.

  The reader is now disconnected immediately, which unregisters it as a consumer
  without consuming anything. Idle channels are still quit gracefully, with the
  same forced-disconnect fallback as before.

  This is reachable whenever a queue name is handed over, which is exactly what
  `@imqueue/rpc` does when a client is destroyed and a new one takes its
  identifier — including from another process, where nothing on the rpc side can
  prevent it.
