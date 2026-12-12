/*!
 * A TCP proxy in front of redis that passes what a client sends slowly, and
 * reads no more from the client while it is behind, as a slow link does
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
import {
    type AddressInfo,
    createConnection,
    createServer,
    type Socket,
} from 'node:net';

export interface SlowProxy {
    /** Port the proxy listens on, on 127.0.0.1. */
    port: number;
    /**
     * Drops every connection at once, with what it has not passed on yet:
     * what a link does to a process that exits.
     */
    close(): Promise<void>;
}

/** Bytes passed on per tick, and the backlog past which the client is not read. */
const CHUNK = 64 * 1024;
const TICK_MS = 20;

export async function startSlowProxy(
    host: string,
    port: number,
): Promise<SlowProxy> {
    const sockets = new Set<Socket>();
    const timers = new Set<ReturnType<typeof setInterval>>();

    const server = createServer(client => {
        const upstream = createConnection({ host, port });
        const backlog: Buffer[] = [];
        let held = 0;

        for (const socket of [client, upstream]) {
            sockets.add(socket);
            socket.on('close', () => sockets.delete(socket));
            socket.on('error', () => undefined);
        }

        client.on('close', () => upstream.destroy());
        upstream.on('close', () => client.destroy());
        upstream.pipe(client);

        client.on('data', (chunk: Buffer) => {
            backlog.push(chunk);
            held += chunk.length;

            if (held > CHUNK) {
                client.pause();
            }
        });

        const timer = setInterval(() => {
            let budget = CHUNK;

            while (budget > 0 && backlog.length) {
                const head = backlog[0];
                const part = head.subarray(0, budget);

                upstream.write(part);
                budget -= part.length;
                held -= part.length;

                if (part.length === head.length) {
                    backlog.shift();
                } else {
                    backlog[0] = head.subarray(part.length);
                }
            }

            if (held <= CHUNK) {
                client.resume();
            }
        }, TICK_MS);

        timers.add(timer);
        client.on('close', () => {
            clearInterval(timer);
            timers.delete(timer);
        });
    });

    await new Promise<void>(resolve =>
        server.listen(0, '127.0.0.1', () => resolve()),
    );

    return {
        port: (server.address() as AddressInfo).port,
        close() {
            for (const timer of timers) {
                clearInterval(timer);
            }

            for (const socket of sockets) {
                socket.destroy();
            }

            return new Promise<void>(resolve => server.close(() => resolve()));
        },
    };
}
