package com.hmdp.controller;


import com.hmdp.dto.Result;
import com.hmdp.entity.Voucher;
import com.hmdp.dto.UserDTO;
import com.hmdp.internal.MerchantShopGrants;
import com.hmdp.utils.UserHolder;
import com.hmdp.service.IVoucherService;
import com.hmdp.service.SeckillPrecheckService;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import javax.annotation.Resource;

/**
 * <p>
 *  前端控制器
 * </p>
 *
 * @author 虎哥
 * @since 2021-12-22
 */
@RestController
@RequestMapping("/voucher")
public class VoucherController {

    @Resource
    private IVoucherService voucherService;

    @Resource
    private SeckillPrecheckService seckillPrecheckService;

    @Resource
    private MerchantShopGrants merchantShopGrants;

    /**
     * 秒杀资格只读预检：库存、时间窗、是否已购买与令牌桶余量。
     */
    @GetMapping("/seckill/precheck/{id}")
    public Result precheckSeckill(@PathVariable("id") Long voucherId) {
        return seckillPrecheckService.precheck(voucherId);
    }

    /**
     * 新增普通券
     * @param voucher 优惠券信息
     * @return 优惠券id
     */
    @PostMapping
    public ResponseEntity<Result> addVoucher(@RequestBody Voucher voucher) {
        if (voucher.getShopId() == null || voucher.getShopId() <= 0) {
            return ResponseEntity.badRequest().body(Result.fail("店铺id不合法"));
        }
        if (!canManage(voucher.getShopId())) {
            return forbidden();
        }
        Result result = voucherService.addVoucher(voucher);
        return voucherWriteResponse(result);
    }

    /**
     * 修改优惠券
     * @param voucher 优惠券信息
     * @return 无
     */
    @PutMapping
    public ResponseEntity<Result> updateVoucher(@RequestBody Voucher voucher) {
        if (voucher.getId() == null || voucher.getId() <= 0) {
            return ResponseEntity.badRequest().body(Result.fail("优惠券id不合法"));
        }
        Voucher existing = voucherService.getById(voucher.getId());
        if (existing == null || !canManage(existing.getShopId())) {
            return forbidden();
        }
        return voucherWriteResponse(voucherService.updateVoucher(voucher));
    }

    private boolean canManage(Long shopId) {
        UserDTO user = UserHolder.getUser();
        return user != null && merchantShopGrants.permits(user.getId(), shopId);
    }

    private static ResponseEntity<Result> forbidden() {
        return ResponseEntity.status(HttpStatus.FORBIDDEN).body(Result.fail("没有此店铺的管理权限"));
    }

    private static ResponseEntity<Result> voucherWriteResponse(Result result) {
        return Boolean.TRUE.equals(result.getSuccess())
                ? ResponseEntity.ok(result)
                : ResponseEntity.badRequest().body(result);
    }

    /**
     * 新增秒杀券
     * @param voucher 优惠券信息，包含秒杀信息
     * @return 优惠券id
     */
    @PostMapping("seckill")
    public Result addSeckillVoucher(@RequestBody Voucher voucher) {
        return voucherService.addSeckillVoucher(voucher);
    }

    /**
     * 查询店铺的优惠券列表
     * @param shopId 店铺id
     * @return 优惠券列表
     */
    @GetMapping("/list/{shopId}")
    public Result queryVoucherOfShop(@PathVariable("shopId") Long shopId) {
       return voucherService.queryVoucherOfShop(shopId);
    }
}
