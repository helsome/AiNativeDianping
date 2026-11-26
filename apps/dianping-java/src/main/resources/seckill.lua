-- ARGV[1]: voucher id
-- ARGV[2]: user id
-- ARGV[3]: current epoch time in milliseconds
local voucherId = ARGV[1]
local userId = ARGV[2]
local currentTime = tonumber(ARGV[3])

local stockKey = 'seckill:stock:' .. voucherId
local orderKey = 'seckill:order:' .. voucherId
local beginKey = 'seckill:begin:' .. voucherId
local endKey = 'seckill:end:' .. voucherId

local stock = redis.call('get', stockKey)
local beginTime = redis.call('get', beginKey)
local endTime = redis.call('get', endKey)

if (not stock or not beginTime or not endTime or not currentTime) then
    return 5
end
if (currentTime < tonumber(beginTime)) then
    return 3
end
if (currentTime > tonumber(endTime)) then
    return 4
end
if (tonumber(stock) <= 0) then
    return 1
end
if (redis.call('sismember', orderKey, userId) == 1) then
    return 2
end

redis.call('incrby', stockKey, -1)
redis.call('sadd', orderKey, userId)
return 0
