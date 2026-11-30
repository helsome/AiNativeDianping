package com.hmdp.controller;

import com.hmdp.dto.MerchantVoucherStats;
import com.hmdp.dto.Result;
import com.hmdp.mapper.VoucherMapper;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.time.LocalDateTime;

@RestController
@RequestMapping("/internal/voucher")
public class InternalVoucherController {
    private final VoucherMapper vouchers;

    public InternalVoucherController(VoucherMapper vouchers) {
        this.vouchers = vouchers;
    }

    @GetMapping("/stats")
    public ResponseEntity<Result> stats(
            @RequestParam("shopId") long shopId,
            @RequestParam(name = "from", required = false)
            @DateTimeFormat(iso = DateTimeFormat.ISO.DATE_TIME) LocalDateTime from,
            @RequestParam(name = "to", required = false)
            @DateTimeFormat(iso = DateTimeFormat.ISO.DATE_TIME) LocalDateTime to
    ) {
        if (shopId <= 0 || (from != null && to != null && !from.isBefore(to))) {
            return ResponseEntity.badRequest().body(Result.fail("店铺id或统计时间范围不合法"));
        }
        MerchantVoucherStats stats = new MerchantVoucherStats(shopId,
                new MerchantVoucherStats.Window(from, to), vouchers.queryVoucherStats(shopId, from, to));
        return ResponseEntity.ok(Result.ok(stats));
    }
}
