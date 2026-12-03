package com.hmdp.mapper;

import com.hmdp.entity.VoucherOrder;
import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

/**
 * <p>
 *  Mapper 接口
 * </p>
 *
 * @author 虎哥
 * @since 2021-12-22
 */
public interface VoucherOrderMapper extends BaseMapper<VoucherOrder> {

    @Select("SELECT * FROM tb_voucher_order WHERE id = #{orderId} AND user_id = #{userId} FOR UPDATE")
    VoucherOrder lockOwnedOrder(@Param("orderId") Long orderId, @Param("userId") Long userId);

    @Update("UPDATE tb_voucher_order SET status = 3, use_time = NOW(), update_time = NOW() "
            + "WHERE id = #{orderId} AND user_id = #{userId} AND status IN (1, 2)")
    int redeem(@Param("orderId") Long orderId, @Param("userId") Long userId);

    @Update("UPDATE tb_voucher_order SET status = 6, refund_time = NOW(), update_time = NOW() "
            + "WHERE id = #{orderId} AND user_id = #{userId} AND status IN (1, 2)")
    int refund(@Param("orderId") Long orderId, @Param("userId") Long userId);

}
