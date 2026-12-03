-- KEYS: available stock, applied refund version
-- ARGV: latest committed refund version, database stock, mode
local stock = redis.call('GET', KEYS[1])
local version = tonumber(ARGV[1])
local mode = ARGV[3]
if not stock then
    -- A refund cannot create a purchasable stock key for an inactive voucher.
    if mode == 'refund' then
        return 0
    end
    redis.call('MSET', KEYS[1], ARGV[2], KEYS[2], ARGV[1])
    return 1
end

-- Existing v1 caches precede the first refund version.
local applied = tonumber(redis.call('GET', KEYS[2]) or '0')
if version < applied then
    return 0
end
if mode == 'replace' then
    redis.call('MSET', KEYS[1], ARGV[2], KEYS[2], ARGV[1])
elseif version > applied then
    redis.call('INCRBY', KEYS[1], version - applied)
    redis.call('SET', KEYS[2], ARGV[1])
end
return 1
