import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReviewSample } from './workbench';

describe('merchant review sample', () => {
  it('separates the sample size from the distinct sources mentioning each topic', () => {
    const markup = renderToStaticMarkup(
      <ReviewSample
        sampleSize={9}
        painPoints={[
          { topic: '排队与等候', sourceHashes: ['a', 'b', 'a'], note: '请核对' },
          { topic: '服务体验', sourceHashes: ['b'], note: '请核对' },
        ]}
      />,
    );
    expect(markup).toContain('共采样 9 条来源');
    expect(markup).toMatch(/排队与等候.*命中 2 条来源/);
    expect(markup).toMatch(/服务体验.*命中 1 条来源/);
  });
});
