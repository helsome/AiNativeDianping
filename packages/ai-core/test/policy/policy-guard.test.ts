import { voucherSchema } from '@dianping/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { PolicyViolationError } from '../../src/policy/errors.js';
import { PolicyGuard } from '../../src/policy/policy-guard.js';
import type { PolicyContext, ToolPolicy } from '../../src/policy/types.js';

const financialTool: ToolPolicy = {
  name: 'voucher.seckill.create',
  permission: 'financial_write',
  schema: z
    .object({
      originalPrice: z.coerce.number().positive(),
      seckillPrice: z.coerce.number().positive(),
      stock: z.coerce.number().int().positive(),
      limitPerUser: z.coerce.number().int().positive(),
    })
    .strict(),
};

const readTool: ToolPolicy = {
  name: 'shop.geo.search',
  permission: 'read',
  schema: z.object({ keyword: z.string().min(1) }).strict(),
};

const reversibleTool: ToolPolicy = {
  name: 'user.sign',
  permission: 'reversible_write',
  schema: z.object({}).strict(),
};

const pricingReadTool: ToolPolicy = {
  name: 'voucher.price.preview',
  permission: 'read',
  schema: z.object({ originalPrice: z.number(), price: z.number() }).strict(),
};

const javaVoucherTool: ToolPolicy = {
  name: 'voucher.java.create',
  permission: 'financial_write',
  schema: voucherSchema
    .pick({ payValue: true, actualValue: true, stock: true })
    .extend({ limitPerUser: z.number().int().positive() })
    .strict(),
};

const guard = new PolicyGuard({
  tools: [
    financialTool,
    javaVoucherTool,
    readTool,
    reversibleTool,
    pricingReadTool,
  ],
});

const validFinancialArgs = {
  originalPrice: 100,
  seckillPrice: 60,
  stock: 100,
  limitPerUser: 1,
};

const financialContext: PolicyContext = {
  allowedTools: ['voucher.seckill.create'],
  grantedPermissions: ['financial_write'],
};

async function expectViolation(
  call: Promise<unknown>,
  code: PolicyViolationError['code'],
): Promise<PolicyViolationError> {
  try {
    await call;
  } catch (error) {
    expect(error).toBeInstanceOf(PolicyViolationError);
    const violation = error as PolicyViolationError;
    expect(violation.code).toBe(code);
    expect(violation.status).toBe(403);
    return violation;
  }
  throw new Error(`expected policy violation ${code}`);
}

describe('PolicyGuard.beforeToolCall', () => {
  it('returns validated and coerced arguments for an allowed financial tool', async () => {
    const result = await guard.beforeToolCall(
      {
        name: 'voucher.seckill.create',
        arguments: {
          originalPrice: '100',
          seckillPrice: '60',
          stock: '100',
          limitPerUser: '1',
        },
      },
      financialContext,
    );

    expect(result).toEqual({
      name: 'voucher.seckill.create',
      arguments: {
        originalPrice: 100,
        seckillPrice: 60,
        stock: 100,
        limitPerUser: 1,
      },
      permission: 'financial_write',
    });
  });

  it('rejects unregistered tools', async () => {
    await expectViolation(
      guard.beforeToolCall(
        { name: 'shell.exec', arguments: {} },
        financialContext,
      ),
      'tool_not_allowed',
    );
  });

  it('rejects a registered tool outside the scene whitelist', async () => {
    await expectViolation(
      guard.beforeToolCall(
        { name: 'shop.geo.search', arguments: { keyword: '火锅' } },
        {
          allowedTools: ['voucher.seckill.create'],
          grantedPermissions: ['read'],
        },
      ),
      'tool_not_allowed',
    );
  });

  it('rejects arguments that fail the Zod schema', async () => {
    const violation = await expectViolation(
      guard.beforeToolCall(
        {
          name: 'voucher.seckill.create',
          arguments: { ...validFinancialArgs, stock: -1 },
        },
        financialContext,
      ),
      'invalid_arguments',
    );
    expect(violation.details?.issues).toBeDefined();
  });

  it('enforces the permission tier hierarchy', async () => {
    await expectViolation(
      guard.beforeToolCall(
        { name: 'voucher.seckill.create', arguments: validFinancialArgs },
        {
          allowedTools: ['voucher.seckill.create'],
          grantedPermissions: ['read'],
        },
      ),
      'permission_denied',
    );

    await expect(
      guard.beforeToolCall(
        { name: 'user.sign', arguments: {} },
        {
          allowedTools: ['user.sign'],
          grantedPermissions: ['reversible_write'],
        },
      ),
    ).resolves.toMatchObject({ permission: 'reversible_write' });

    await expect(
      guard.beforeToolCall(
        { name: 'shop.geo.search', arguments: { keyword: '火锅' } },
        {
          allowedTools: ['shop.geo.search'],
          grantedPermissions: ['reversible_write'],
        },
      ),
    ).resolves.toMatchObject({ permission: 'read' });
  });

  it('blocks a seckill discount below 50 percent', async () => {
    const violation = await expectViolation(
      guard.beforeToolCall(
        {
          name: 'voucher.seckill.create',
          arguments: { ...validFinancialArgs, seckillPrice: 49 },
        },
        financialContext,
      ),
      'discount_below_floor',
    );
    expect(violation.details).toMatchObject({
      originalPrice: 100,
      salePrice: 49,
    });
  });

  it('allows exactly 50 percent and higher discounts', async () => {
    await expect(
      guard.beforeToolCall(
        {
          name: 'voucher.seckill.create',
          arguments: { ...validFinancialArgs, seckillPrice: 50 },
        },
        financialContext,
      ),
    ).resolves.toMatchObject({ name: 'voucher.seckill.create' });

    await expect(
      guard.beforeToolCall(
        {
          name: 'voucher.seckill.create',
          arguments: { ...validFinancialArgs, seckillPrice: 80 },
        },
        financialContext,
      ),
    ).resolves.toMatchObject({ name: 'voucher.seckill.create' });
  });

  it('blocks stock above 500 per issuance', async () => {
    await expectViolation(
      guard.beforeToolCall(
        {
          name: 'voucher.seckill.create',
          arguments: { ...validFinancialArgs, stock: 501 },
        },
        financialContext,
      ),
      'stock_exceeds_cap',
    );
  });

  it('blocks a per-user purchase limit above 1', async () => {
    await expectViolation(
      guard.beforeToolCall(
        {
          name: 'voucher.seckill.create',
          arguments: { ...validFinancialArgs, limitPerUser: 2 },
        },
        financialContext,
      ),
      'per_user_limit_exceeded',
    );
  });

  it('enforces the 5-discount floor on real Java payValue/actualValue fields', async () => {
    const context: PolicyContext = {
      allowedTools: ['voucher.java.create'],
      grantedPermissions: ['financial_write'],
    };
    const base = {
      payValue: 60,
      actualValue: 100,
      stock: 100,
      limitPerUser: 1,
    };

    const violation = await expectViolation(
      guard.beforeToolCall(
        { name: 'voucher.java.create', arguments: { ...base, payValue: 49 } },
        context,
      ),
      'discount_below_floor',
    );
    expect(violation.details).toMatchObject({
      originalPrice: 100,
      salePrice: 49,
    });

    await expect(
      guard.beforeToolCall(
        { name: 'voucher.java.create', arguments: { ...base, payValue: 50 } },
        context,
      ),
    ).resolves.toMatchObject({
      arguments: { payValue: 50, actualValue: 100 },
      permission: 'financial_write',
    });
  });

  it('enforces stock and per-user caps on the real Java voucher shape', async () => {
    const context: PolicyContext = {
      allowedTools: ['voucher.java.create'],
      grantedPermissions: ['financial_write'],
    };
    const base = {
      payValue: 60,
      actualValue: 100,
      stock: 100,
      limitPerUser: 1,
    };

    await expectViolation(
      guard.beforeToolCall(
        { name: 'voucher.java.create', arguments: { ...base, stock: 501 } },
        context,
      ),
      'stock_exceeds_cap',
    );
    await expectViolation(
      guard.beforeToolCall(
        {
          name: 'voucher.java.create',
          arguments: { ...base, limitPerUser: 2 },
        },
        context,
      ),
      'per_user_limit_exceeded',
    );
    await expect(
      guard.beforeToolCall(
        { name: 'voucher.java.create', arguments: { ...base, stock: 500 } },
        context,
      ),
    ).resolves.toMatchObject({ name: 'voucher.java.create' });
  });

  it('does not apply financial red lines to read tools', async () => {
    await expect(
      guard.beforeToolCall(
        {
          name: 'voucher.price.preview',
          arguments: { originalPrice: 100, price: 10 },
        },
        {
          allowedTools: ['voucher.price.preview'],
          grantedPermissions: ['read'],
        },
      ),
    ).resolves.toMatchObject({ permission: 'read' });
  });

  it('honours defaultAllowedTools when a call has no scene whitelist', async () => {
    const restricted = new PolicyGuard({
      tools: [financialTool, readTool],
      defaultAllowedTools: ['voucher.seckill.create'],
    });

    await expectViolation(
      restricted.beforeToolCall(
        { name: 'shop.geo.search', arguments: { keyword: '火锅' } },
        { grantedPermissions: ['read'] },
      ),
      'tool_not_allowed',
    );
  });
});
