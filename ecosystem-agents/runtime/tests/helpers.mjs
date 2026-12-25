/** Process and server setup shared by the runtime's tests. */

/** A spawned child's exit status and everything it wrote, once it closes. */
export function collect(child) {
    return new Promise((resolve) => {
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (c) => (stdout += c));
        child.stderr.on("data", (c) => (stderr += c));
        child.on("close", (status) => resolve({ status, stdout, stderr }));
    });
}

/** `server` listening on a loopback port the system picks. */
export async function listenLoopback(server) {
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address();
    return { port, origin: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(r)) };
}
