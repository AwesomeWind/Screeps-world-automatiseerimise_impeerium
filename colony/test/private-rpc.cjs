// Loaded only by the isolated test runner and its engine/storage children.
const path = require('node:path');
const rpc = require(require.resolve('@screeps/common/lib/rpc', { paths: [path.dirname(process.argv[1])] }));
for (const name of ['RpcClient', 'RpcServer']) {
    const Original = rpc[name];
    rpc[name] = class extends Original {
        constructor(socket, ...args) {
            socket.setNoDelay(true);
            super(socket, ...args);
        }
    };
}
