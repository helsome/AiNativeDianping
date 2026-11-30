package com.hmdp.mapper;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.hmdp.entity.Voucher;
import com.hmdp.dto.MerchantVoucherStats;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

import java.time.LocalDateTime;
import java.util.List;

/**
 * <p>
 *  Mapper 接口
 * </p>
 *
 * @author 虎哥
 * @since 2021-12-22
 */
public interface VoucherMapper extends BaseMapper<Voucher> {

    @Select("SELECT * FROM tb_voucher WHERE id = #{voucherId} FOR UPDATE")
    Voucher lockById(@Param("voucherId") Long voucherId);

    List<Voucher> queryVoucherOfShop(@Param("shopId") Long shopId);

    List<MerchantVoucherStats.Counts> queryVoucherStats(
            @Param("shopId") Long shopId, @Param("from") LocalDateTime from, @Param("to") LocalDateTime to);
}
