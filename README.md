# I Message Queue (@imqueue/core)

[![Build Status](https://img.shields.io/github/actions/workflow/status/imqueue/core/build.yml)](https://github.com/imqueue/core/actions/workflows/build.yml)
[![npm version](https://img.shields.io/npm/v/@imqueue/core)](https://www.npmjs.com/package/@imqueue/core)
[![License](https://img.shields.io/badge/license-GPL-blue.svg)](https://github.com/imqueue/core/blob/master/LICENSE)

Simple JSON-based messaging queue for inter-service communication in Node.js &
TypeScript back-ends — the Redis-backed transport that powers the @imqueue
framework. Fast, poll-free delivery with optional guaranteed mode.

**Documentation:** full guides, tutorial and API reference at
[imqueue.org](https://imqueue.org/). Commercial licensing & support for
closed-source products at [imqueue.com](https://imqueue.com/).

**Using an AI assistant?** Point it at [imqueue.org/llms.txt](https://imqueue.org/llms.txt)
for a machine-readable index of the docs, or see [AGENTS.md](./AGENTS.md). Current
version, licence and Node floor for every package:
[imqueue.org/status.json](https://imqueue.org/status.json).

**Related packages:**

- [@imqueue/rpc](https://github.com/imqueue/rpc) - RPC-like client/service
  implementation over @imqueue/core.
- [@imqueue/cli](https://github.com/imqueue/cli) - Command Line Interface
  for imqueue.

# Features

With current implementation on RedisQueue:

- **Fast, unreliable** message delivery (if a consumer grabs the message and dies,
  the message will be lost). Up to ~35–40k of 1Kb messages per second on an i7 core
  by benchmarks.
- **Fast, guaranteed** message delivery (only 1.5–2 times slower than
  unreliable mode). If a consumer grabs a message and dies, it will be rescheduled
  to the queue. Up to ~20–25k of 1Kb messages per second on an i7 core by benchmarks.
- **No timers or constant Redis polling** used for implementation, resulting in
  no delays in delivery and low CPU usage on application workers. When idle,
  it consumes no resources.
- **Supports Gzip compression for messages** (decreases traffic usage but is slower).
- **TLS on the wire**, including mutual TLS, on every connection the queue
  opens — and switchable from the environment, without a code change.
- **Concurrent workers model supported**, the same queue can have multiple
  consumers.
- **Delayed messages supported**, fast as ~10K of 1Kb messages per second on i7
  core by benchmarks.
- **Safe, predictable scaling of queues**. Scaling the number of workers does not
  increase traffic usage.
- **Round-robin message balancing between multiple Redis instances**. This
  allows easy horizontal scaling of the messaging queue across Redis instances,
  for queued messages and pub/sub events alike.
- **TypeScript included!**

# Requirements

Currently this module has only one available adapter, which is Redis. Redis server
6.2+ is required, because safe (guaranteed) delivery moves each message with the
`LMOVE`/`BLMOVE` commands, which arrived in 6.2. Unreliable delivery uses `BRPOP`
alone and runs on 3.2+, so an older server is only enough if `safeDelivery` stays
off — which is not what most deployments want.

If the config command is disabled on Redis, you must manually enable keyspace
notification events (particularly when using AWS ElasticCache), like this:

```
notify-keyspace-events Ex
```

Otherwise the queue configures them itself, and does so without disturbing your
own setup: it reads `notify-keyspace-events`, appends only the flags it is
missing (`E` and `x`) and leaves everything else — including flags enabled by
an operator or by other code sharing the same Redis — in place. Any superset of
`Ex` is accepted as is, so no `CONFIG SET` is issued at all. It checks again
whenever its watcher reconnects, so a broker restart that drops a value set at
runtime is repaired without restarting the service.

The client library is ioredis 6. Every connection the queue opens asks for
RESP2 (`protocol: 2`), the protocol ioredis 5 spoke, so the commands on the
wire, the reply shapes and the rules for a subscribed connection are what they
were. A connection you hand to the queue yourself keeps its own settings.

More adapters will be added in the future as needed.

# Install

```bash
npm i --save @imqueue/core
```

# Usage

```typescript
import IMQ, { IMessageQueue, IJson } from '@imqueue/core';

(async () => {
    const queueOne: IMessageQueue = IMQ.create('QueueOne');
    const queueTwo: IMessageQueue = IMQ.create('QueueTwo');

    // start queues
    await queueOne.start();
    await queueTwo.start();

    // handle queue messages
    queueOne.on('message', (message: IJson, id: string, fromQueue: string) => {
        console.log('queueOne message received:', message, id, fromQueue);

        if (message.delay) {
            queueOne.destroy();
            queueTwo.destroy();
        }
    });
    queueTwo.on('message', (message: IJson, id: string, fromQueue: string) => {
        console.log('queueTwo message received:', message, id, fromQueue);
    });

    // sending queue messages
    await queueOne.send('QueueTwo', { hello: 'two' });
    await queueTwo.send('QueueOne', { hello: 'one' });

    // sending delayed messages
    const delay = 1000;
    await queueOne.send('QueueOne', { delay }, delay);
})();
```

# Guaranteed delivery

`safeDelivery` moves a message atomically out of the queue into a worker-owned
key as it is popped, and keeps it there until the message has been handled. A
worker that dies at any point before then — before it starts, or halfway through
the handler — leaves the message behind to be re-queued rather than taking it
down.

**How a listener says it has finished is its return value.** Return a promise and
the message stays checked out until it settles:

```typescript
const queue = IMQ.create('Orders', { safeDelivery: true });

queue.on('message', async (message, id, fromQueue) => {
    await handle(message);      // the message is checked out for all of this
});
```

Return anything else and the message is released as the listener returns. Every
registered listener is consulted, and the message is released once all the
promises they returned have settled — settled, not fulfilled: a handler that
throws has still had its turn, and re-delivering on a rejection would retry a
poison message forever.

That return value is also the lever for opting out. To have a message released
at dispatch, as releases before 4.0 did, simply do not return its promise:

```typescript
queue.on('message', message => {
    void handle(message);       // released immediately; a crash loses it
});
```

`safeDeliveryTtl` is not that lever and never was — the key used to be deleted
at dispatch, so no value of it bounded a dispatched message's lifetime then, and
none bounds one now.

| option | default | meaning |
|---|---|---|
| `safeDelivery` | `false` | move messages through a worker-owned key, held until handled |
| `safeDeliveryTtl` | `300000` | the longest a message may be worked on |

A message comes back on either of two counts, because there are two ways to lose
one.

The **process dying** is caught by the broker: the worker key names the process
that took it, and the watcher reclaims the lease once that process leaves
`CLIENT LIST`. That is a fact the broker holds rather than an inference from a
clock, so it is noticed as fast as the socket closes, and nothing has to be
renewed to keep a live lease alive. Workers riding out a reconnect get one sweep
of grace, and if the client list cannot be read at all, leases are left to their
budget rather than guessed at.

**One handler wedging** is caught by `safeDeliveryTtl`, and only by it. A worker
can be up, connected and happily serving other messages while one handler is
stuck forever — liveness cannot see that, and restarting an otherwise healthy
process is not a recovery strategy. Set the budget to the longest a handler in
your system can legitimately take, with headroom: a slow upstream is the usual
reason for a large value — a data vendor with no job API, screen-scraping behind
an HTTP call, anything that can run for minutes. Set it too low and a message is
reclaimed from a worker still legitimately working on it.

Two internals deliberately do not scale with this value. The maintenance sweep
runs on `watcherCheckDelay` (5 s by default), so a dead worker is still found
within seconds however generous the budget — that, not `safeDeliveryTtl`, is the
latency for a crashed worker's message coming back. And the reader's blocking
pop is half the budget capped at 5 s, so a message is not born having already
spent much of it.

Delivery is **at-least-once** in every mode. Holding the lease narrows the window
in which in-flight work is lost — it does not close it, and `SIGKILL` on the
whole node, an OOM kill or a lost machine still take work with them — so handlers
must be idempotent.

# Reading several messages at once

Without safe delivery a queue reads with `BRPOP`: one round trip per message.
With `readBatchSize: n` (n above 1, Redis 7.0 or later) it reads with
`BLMPOP … COUNT n` instead. It still blocks while the queue is empty and still
takes one message when only one waits, but when several wait it takes up to n of
them in one round trip and hands them to the `message` listeners in order.

On a local Redis 7, reading a backlog of 20,000 small messages:

| `readBatchSize` | Time | Reads | Reader's CPU |
| --- | --- | --- | --- |
| 1 (default) | 740 ms | 20,000 | 350 ms |
| 8 | 108 ms | 2,500 | 72 ms |
| 32 | 30 ms | 625 | 25 ms |

What it costs: a crash loses every message whose handler had not finished, as
without the option, but a batch starts up to n handlers at once, so up to n - 1
more can be in flight. A clean stop loses nothing: a batch already taken is
handed out whole. Keep n small (4–8) on a queue several processes share, so one
does not take a burst the others could share; a queue only one process reads,
such as a client's reply queue, can take more. Where a message must survive a
crash, use safe delivery, which ignores this option.

A broker older than 7.0 refuses `BLMPOP` before taking anything. The queue
then logs one warning and reads one message at a time from that broker.

# The watcher, and large fleets

One connection per prefix, the watcher, moves delayed messages when they fall
due and runs the safe-delivery sweep. Every queue looks after it: on start it
asks the broker who is connected (`CLIENT LIST`) and becomes the watcher if
nobody is, and `watcherCheckDelay` repeats the question. `CLIENT LIST`
answers with every connection the broker has, so in a large fleet the answers
are large, and when a broker joins, every queue of every process asks it at
once. On one fleet of about 2,000 connections that was 960 MB of answers queued
on a broker within 25 seconds of it starting, past its `maxmemory`, and the
broker refused every write for a minute.

Queues of one process that share a writer and ask at the same moment share one
answer. A queue that sends no delayed message and uses no safe delivery has no
use for the watcher at all: start it with `watcher: false` and it never asks,
never hosts the watcher and runs no watcher check. Keep it on for at least one
queue of the prefix wherever delayed messages or safe delivery are used.

## One watcher owner

The watcher is owned through one lock per prefix. Its value names the owning
process, as its connection names do, so a queue that finds no watcher
connected judges the lock from a client list it asks for after reading the
lock:

- the named process is gone: the lock is taken at once;
- the named process is connected: the lock is left alone while that owner
  opens its watcher connection, and taken when seen with no watcher on three
  checks in a row, so a process that holds the lock and never watches does
  not keep it;
- the lock names nobody, as versions before this one write it, or names this
  process under another value: it is taken when seen with no watcher on two
  checks in a row.

Every take is a compare-and-set on the value just judged, so of several queues
only one takes it. A process restarted in the same container, with the same
pid and host name, is named by the old lock too: it takes that lock after two
checks itself, or another process after three.

The owner reads the lock on each check and steps down when it no longer holds
its value, so a take from an owner that was in fact alive leaves one owner. An
owner whose watcher connection drops reconnects it itself, within about a
second. A queue of an older version beside it may still delete a lock it finds
without a watcher and take it; the newer owner then steps down, so the prefix
keeps one owner. Two older queues can still both end up owning it.

## Presence without the client list

`watcherPresence: 'key'` stops reading `CLIENT LIST` for the watcher and for
safe delivery. The default, `'clients'`, keeps today's behavior.

- **The watcher.** The election lock gets an expiry of twice
  `watcherCheckDelay`, renewed by its owner on every check. Another queue's
  check is one `PTTL` of the lock. Only a lock with no expiry, taken by a
  `'clients'` queue or an older version, is judged by the client list, as
  before. A lock with an expiry is never taken from its owner; the owner steps
  down if it finds the lock gone or someone else's.
- **Safe delivery.** A worker keeps a key of its own process alive (renewed
  every half check period, expiring after one and a half) and marks its leases
  `:worker:hb-<id>:…`. The sweep returns a marked lease's message once its
  deadline passes or its owner's key has lapsed. A lease without the mark is
  judged as `'clients'` judges it, and only a sweep that finds one reads the
  client list.

Queues of both modes and older versions can share a prefix: one lock decides
the owner in both, and a `'key'` owner keeps its watcher connection named as
before. Measured on a local Redis 7 with three processes of one queue at the
default check delay, over 30 s: `'clients'` sent 18 `CLIENT LIST`, `'key'`
none (13 `PTTL`, 11 lock renewals, 37 alive-key writes instead). A
`CLIENT LIST` answer grows with every connection of the broker; the commands
that replace it do not.

A missing alive key is trusted only by an owner that has seen the broker
steadily. A new owner's first sweep, and the first sweep after a gap of more
than 1.25 check periods between its own lock renewals (a broker outage, or the
owner itself frozen), return only leases past their deadline. From the next
sweep on, a lease whose owner's key is still missing comes back. So an outage
that let every worker's key lapse does not send every message in flight a
second time: the workers renew their keys before that next sweep.

What it costs, measured in a local test at the default check delay of 5 s:

| A process killed | `'clients'` | `'key'` |
| --- | --- | --- |
| A worker holding a message | back after 4.7 s | back after 14.7 s (7.5–15 s, by when it dies) |
| The watcher's owner, holding one | – | back after 13.5 s |

**Under `'key'` a worker frozen for longer than 2 check periods can have a
message it is still working on delivered a second time**, because its alive
key lapses while it is frozen. `'clients'` does not do this: a frozen worker
keeps its connection, so it stays in the client list. `watcherCheckDelay` is
the knob: a longer check delay tolerates a longer freeze and brings a dead
worker's message back later, in the same proportion. Delivery is
at-least-once in every mode, so handlers should be idempotent either way.

`'key'` needs `watcherCheckDelay` above 0, and `cleanup` still reads the
client list, in the watcher's owner only.

# The cluster manager's worker thread

`UDPClusterManager` listens for broker announcements on a worker thread.
A worker thread inherits the options of the process that starts it, so a
process started with a preload (`node --import ./tracing.js …`) runs that
preload again inside the worker, which needs nothing
but `node:dgram`. With a tracing kit preloaded, that is the whole kit loaded a
second time.

Pass `workerExecArgv` to choose the worker's options yourself; `[]`
starts it with none:

```typescript
new UDPClusterManager({ workerExecArgv: [] });
```

Left unset, the worker inherits the parent's options, as it always has.
Managers asking for different options never share one worker.

# Pub/sub across several brokers

A clustered queue subscribes on every broker it knows, including brokers that
join later, and publishes each event on **one** of them, picked by the same
health-aware round-robin that `send()` uses. So every subscriber receives each
event once, and the event stream splits across the brokers: adding a broker
takes pub/sub load off the others, as it does for queued messages.

A broker that was just discovered is not picked until it has been known for
`publishSettleTime` (7 s by default, or `IMQ_PUBLISH_SETTLE_TIME`), giving
every subscriber time to discover it and subscribe on it; when no broker is
that old, any ready one is used. A publish that fails on its broker is retried
once on another ready broker before it rejects.

An event reaches only the subscribers that are subscribed on the broker it
went to. Where some subscribers do not hold the whole fleet — a single-host
queue, or a cluster manager limited to part of it — set `publishFanOut: true`
on the publisher to write every event to every broker, as releases before
3.9.0 did. A clustered subscriber then receives each event once per broker
and has to deduplicate.

# Transport encryption (TLS)

Set `tls` and every connection the queue opens — reader, writer, watcher and
subscription alike — is encrypted. `true` connects with Node's defaults,
verifying the broker against the system trust store; an object is handed to
`tls.connect()` as given:

```typescript
import { readFileSync } from 'node:fs';

const queue = IMQ.create('Orders', {
    host: 'redis.internal',
    port: 6380,
    password: process.env.REDIS_PASSWORD,
    tls: {
        ca: readFileSync('/etc/redis-tls/ca.crt'),          // a private CA
        cert: readFileSync('/etc/redis-tls/client.crt'),    // mutual TLS,
        key: readFileSync('/etc/redis-tls/client.key'),     // if the broker
    },                                                      // asks for it
});
```

The broker has to be listening for TLS — `tls-port 6380` and a server
certificate, plus `tls-auth-clients yes` if you are using client certificates.
A server that is not will refuse the handshake, and the queue reports the
failure rather than falling back to plaintext: there is no downgrade path.

| option | default | meaning |
|---|---|---|
| `tls` | `undefined` | `true` for Node's defaults, an object for `tls.connect()`, `false` to force plaintext |

## Turning it on without a code change

With `tls` left unset, the environment is consulted, so a deployment can encrypt
a fleet it does not want to edit:

| variable | meaning |
|---|---|
| `IMQ_REDIS_TLS` | `1` enables TLS with default verification; `0` forces plaintext and wins over everything below |
| `IMQ_REDIS_TLS_CA_FILE` | PEM bundle to verify the broker against — implies `IMQ_REDIS_TLS=1` |
| `IMQ_REDIS_TLS_CERT_FILE`, `IMQ_REDIS_TLS_KEY_FILE` | client certificate and key for mutual TLS — imply `IMQ_REDIS_TLS=1` |
| `IMQ_REDIS_TLS_KEY_PASSPHRASE` | passphrase of an encrypted private key |
| `IMQ_REDIS_TLS_SERVERNAME` | expected certificate name, when it is not the host you connect to |
| `IMQ_REDIS_TLS_REJECT_UNAUTHORIZED` | `0` accepts an unverified certificate — see the warning below |

Passing `tls` explicitly always wins, `tls: false` included. The certificate
files are read as the queue is constructed, and an unreadable one throws: a
mistyped path or an unmounted secret stops the process rather than leaving it
talking to the broker in the clear.

## Two things that will bite you

**The certificate is checked against the host you connect to**, which is a
problem the moment you connect to an address. See below.

**`rejectUnauthorized: false` is not "TLS with less fuss".** It encrypts the
connection and then accepts whatever certificate answers, which is exactly what
an interceptor needs. The queue logs a warning when it sees it. Use it to poke
at a self-signed broker on your laptop, never in a deployment — supply the `ca`
instead, which is no harder and actually authenticates the server.

## Rotating certificates

Certificates expire, and the material is read **once**, as the queue is
constructed. A file replaced in place at the same path — which is what
cert-manager, Vault and a rotated Kubernetes secret all do — is not picked up
by a running process, and neither a reconnect nor a broker restart re-reads it.

So plan for a restart. Roll the pods when the secret changes and the new
material is loaded on the way up, which is what most deployments do anyway.
What you must not do is let the old certificate expire before that restart
happens.

Rotating the **certificate authority** is the case that needs care, because
every client must trust the new CA before the broker starts presenting
certificates signed by it. `ca` takes an array, so trust both across the
overlap:

```typescript
tls: { ca: [readFileSync('ca-old.crt'), readFileSync('ca-new.crt')] }
```

Roll the fleet with both trusted, switch the broker, then drop the old one on
the next roll. `IMQ_REDIS_TLS_CA_FILE` points at a single file, but a PEM
bundle — several certificates concatenated into one file — works there and is
the usual way to do this from the environment.

## Brokers addressed by IP

Cluster discovery announces **addresses**, not names, so a queue dials
`10.1.2.3` and the default check compares that against the certificate — which
cannot carry an address nobody knew when it was issued. The handshake fails
with `ERR_TLS_CERT_ALTNAME_INVALID`.

Pin `servername` and the check runs against that name instead of the address:

```typescript
tls: { ca, servername: 'redis-broker.internal' }
```

Or, with no code at all, `IMQ_REDIS_TLS_SERVERNAME=redis-broker.internal`.

This is not a weakening. Certificate verification is two independent checks —
*is this certificate signed by an authority I trust*, and *does it name who I
expected to reach*. Pinning `servername` changes only the second, from an
address that is an accident of scheduling to an identity that is stable. A
broker without a certificate from your CA is refused exactly as before; so is
one whose certificate names something else. The specs in `test/integration/`
assert all three.

Issuing an IP SAN instead works, and needs no `servername` — but only where
broker addresses are stable and known in advance. An autoscaled pool's are
neither, and that is the point: **the certificate names an identity, not a
location.** A broker that scales out, is rescheduled, or comes back on a
different address presents the same certificate as before, and the client
verifies it against the same pinned name. Nothing is issued, re-issued or
reloaded when an address changes — there is no per-pod PKI to run, and one
certificate serves the whole pool.

Concretely, on Kubernetes: one `Certificate` for `redis-broker.internal`, its
Secret mounted by every broker pod, its `ca.crt` mounted by every service pod,
and `IMQ_REDIS_TLS_CA_FILE` plus `IMQ_REDIS_TLS_SERVERNAME` set in the service
deployment. Scaling the broker pool changes nothing about any of it.

**This is also what makes UDP discovery safe to keep.** The announce channel is
unauthenticated, so anyone who can inject a broadcast can point a service at an
address of their choosing. With TLS and a private CA, the worst that address can
do is fail to complete a handshake: it cannot present a certificate your CA
signed, so a spoofed announcement costs you a connection rather than the
traffic on it. That converts an interception risk into a denial-of-service one.
It does not authenticate the announcements themselves.

## Connection sharing

Writer and watcher connections are shared per server within a process, and that
sharing accounts for TLS: queues reaching the same host and port under different
TLS configurations get separate connections. A queue that asked for encryption
can never be handed a plaintext socket another queue opened first, nor the
reverse. Configurations equal by value — the same anchors, the same client
certificate, the same callbacks — still share.

## What it does not cover

`UDPClusterManager` announces cluster membership over unauthenticated UDP
broadcast, and `tls` does not touch that: it secures the queue's connections to
the broker, not the discovery channel that tells it which brokers exist. Treat
UDP discovery as trusted-network-only regardless of this setting.

# Benchmarking

First, make sure redis-server is running on localhost. The current version of the
benchmark requires Redis to be running on localhost so it can measure its CPU
usage statistics.

All workers during the benchmark test will have dedicated CPU affinity to ensure
the collected statistics are as accurate as possible.

```bash
git clone git@github.com:imqueue/core.git
cd core
node benchmark -c 4 -m 10000
```

Other possible benchmark options:

```
node benchmark -h
Options:
  --version                     Show version number                    [boolean]
  -h, --help                    Show help                              [boolean]
  -c, --children                Number of children test process to fork
  -d, --delay                   Number of milliseconds to delay message delivery
                                for delayed messages. By default delayed
                                messages is of and this argument is equal to 0.
  -m, --messages                Number of messages to be sent by a child process
                                during test execution.
  -z, --gzip                    Use gzip for message encoding/decoding.[boolean]
  -s, --safe                    Use safe (guaranteed) message delivery
                                algorithm.                             [boolean]
  -e, --example-message         Path to a file containing JSON of example
                                message to use during the tests.
  -p, --port                    Redis server port to connect to.
  -t, --message-multiply-times  Increase sample message data given number of
                                times.
```

The number of child workers running message queues is limited to the number of CPUs
in the system minus 2. The first CPU (CPU0) is reserved for OS tasks and the stats
collector process. The second CPU (CPU1) is dedicated to the local Redis process.
All others are available to run queue workers.

For example, on an 8-core machine you can safely run up to 6 workers. On a 4-core
machine, this limit is 2 workers. If there are fewer cores, the results will not
provide good visibility of the load.

**NOTE:** The paragraphs above apply to Linux only. On macOS there is no reliable way
to set process CPU affinity, and Windows support is not currently implemented for
benchmarking. This does not mean the benchmark won't work on macOS or Windows, but
the results will not be accurate or predictable on those platforms.

## Running Unit Tests

Tests run on the native Node.js test runner (`node:test`) with `node:assert` and
no external test framework, so a plain clone and install is all that is needed:

```bash
git clone git@github.com:imqueue/core.git
cd core
npm install
npm test
```

To produce a coverage report use:

```bash
npm run test-coverage        # prints coverage summary to the console
npm run test-lcov            # writes coverage/lcov.info
```

## License

This project is licensed under the GNU General Public License v3.0.
See the [LICENSE](LICENSE)
