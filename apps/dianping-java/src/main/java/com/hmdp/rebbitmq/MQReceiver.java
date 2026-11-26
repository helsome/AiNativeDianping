package com.hmdp.rebbitmq;

import com.alibaba.fastjson.JSON;
import com.hmdp.config.RabbitMQTopicConfig;
import com.hmdp.entity.VoucherOrder;
import com.hmdp.event.DomainEventPublisher;
import com.hmdp.service.ISeckillVoucherService;
import com.hmdp.service.IVoucherOrderService;
import lombok.extern.slf4j.Slf4j;
import org.springframework.amqp.AmqpRejectAndDontRequeueException;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import javax.annotation.Resource;

/**
 * 消息消费者
 */
@Slf4j
@Service
public class MQReceiver {

    @Resource
    IVoucherOrderService voucherOrderService;

    @Resource
    ISeckillVoucherService seckillVoucherService;

    @Resource
    DomainEventPublisher domainEventPublisher;
    /**
     * 接收秒杀信息并下单
     * @param msg
     */
    @Transactional
    @RabbitListener(queues = RabbitMQTopicConfig.QUEUE)
    public void receiveSeckillMessage(String msg){
        log.info("接收到消息: "+msg);
        VoucherOrder voucherOrder = JSON.parseObject(msg, VoucherOrder.class);

        Long voucherId = voucherOrder.getVoucherId();
        //5.一人一单
        Long userId = voucherOrder.getUserId();
        //5.1查询订单
        int count = voucherOrderService.query().eq("user_id",userId).eq("voucher_id", voucherId).count();
        //5.2判断是否存在
        if(count>0){
            //用户已经购买过了
            log.info("重复投递的秒杀消息已忽略: userId={}, voucherId={}", userId, voucherId);
            return ;
        }

        //6.先插入订单，由 tb_voucher_order(user_id, voucher_id) 唯一键兜底并发与重投。
        try {
            if (!voucherOrderService.save(voucherOrder)) {
                log.warn("秒杀订单写入返回 false: userId={}, voucherId={}", userId, voucherId);
                return;
            }
        } catch (DuplicateKeyException e) {
            log.info("唯一键拦截重复秒杀订单: userId={}, voucherId={}", userId, voucherId);
            return;
        }

        //7.扣减库存；失败时抛出运行时异常回滚刚插入的订单，并拒绝重投避免热循环。
        boolean success = seckillVoucherService
                .update()
                .setSql("stock = stock-1")
                .eq("voucher_id", voucherId)
                .gt("stock",0)//cas乐观锁
                .update();
        if(!success){
            log.error("库存不足，回滚已预留订单: userId={}, voucherId={}", userId, voucherId);
            throw new AmqpRejectAndDontRequeueException(
                    "seckill stock insufficient after order reservation");
        }

        domainEventPublisher.orderCreated(voucherOrder);
    }

}
