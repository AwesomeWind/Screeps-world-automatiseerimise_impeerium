const version = '1795421510625';
const clock = (overrides = {}) => ({tick: 100, nowMs: 1_000_000, version, shard: 'shard3', ...overrides});
function request(overrides = {}) {
    return {schemaVersion:1, runId:'pilot_window', requestId:'fixed_request', branch:'default',
        shard:'shard3', roomName:'W49N41', version, mainSha256:'a'.repeat(64), mapSha256:'b'.repeat(64),
        activationAtTick:100, endsAtTick:10101, issuedAtMs:999_000, expiresAtMs:58_599_000, preflightTick:90,
        ...overrides};
}
const approval = request => ({schemaVersion:1,request:{...request},referenceTick:request.activationAtTick-1,
    telemetryTick:Math.max(request.preflightTick,request.activationAtTick-9)});
const fact = (request, overrides = {}) => ({request, approval:request ? approval(request) : null, roomName:'W49N41', legacySelector:null, safe:true,
    admissionReady:true, ...overrides});
module.exports = {version, clock, request, fact, approval};
