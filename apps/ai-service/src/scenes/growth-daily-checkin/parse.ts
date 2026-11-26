import {
  CHECKIN_RECALL_TOP_K,
  checkinMetadataSchema,
  type CheckinToolInput,
} from './schema.js';

export const CHECKIN_INVALID_CODE = 'growth_daily_checkin_input_invalid';
export const CHECKIN_DEFAULT_LOCATION = {
  x: 120.15012,
  y: 30.3341,
  label: '杭州拱宸桥演示商圈（默认定位）',
} as const;

export class CheckinInputError extends Error {
  readonly status = 400;

  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'CheckinInputError';
  }
}

export function parseCheckinInput(
  input: string,
  rawMetadata: unknown,
): CheckinToolInput {
  const parsed = checkinMetadataSchema.safeParse(rawMetadata ?? {});
  if (!parsed.success) {
    throw new CheckinInputError(
      CHECKIN_INVALID_CODE,
      `metadata 无效：${parsed.error.issues
        .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
        .join('; ')}`,
    );
  }
  const locationInput = parsed.data.location;
  const location =
    locationInput === undefined
      ? {
          x: CHECKIN_DEFAULT_LOCATION.x,
          y: CHECKIN_DEFAULT_LOCATION.y,
          label: CHECKIN_DEFAULT_LOCATION.label,
          source: 'default' as const,
        }
      : {
          x: locationInput.x,
          y: locationInput.y,
          label: locationInput.label ?? '请求定位',
          source: 'provided' as const,
          ...(locationInput.area === undefined
            ? {}
            : { area: locationInput.area }),
        };
  const memoryQuery = input.normalize('NFKC').trim();
  return {
    location,
    memoryQuery: memoryQuery === '' ? '签到 餐饮偏好' : memoryQuery,
    recallTopK: CHECKIN_RECALL_TOP_K,
  };
}
