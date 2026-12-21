// @vitest-environment jsdom
// components/ShopLpPageView.test.tsx
// LP風ページの描画確認: 中身のある段だけが出て、空の段は見出しごと
// 出ないこと、価格表示（元価格→クーポン価格）が出ること。
import { describe, expect, it } from 'vitest';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import ShopLpPageView from './ShopLpPageView';
import { emptyShopLpSlots, type ExhibitorLpPage } from '@/lib/event-lp-page';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

async function renderLp(lpPage: ExhibitorLpPage) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <ShopLpPageView
        locale="ja"
        eventName="テストイベント"
        shopName="たこ焼き屋"
        mainPhotoUrl={null}
        lpPage={lpPage}
      />,
    );
  });
  return { container, root };
}

const fullLp: ExhibitorLpPage = {
  catchCopy: '焼きたて熱々',
  shop: {
    sellingPoints: [{ title: '銅板焼き', text: '外はカリッと' }],
    menuItems: [
      {
        name: 'たこ焼き8個',
        description: '看板商品',
        price: 600,
        couponPrice: 500,
        imageUrl: null,
        badge: '人気No.1',
      },
    ],
    story: { quote: '屋台歴20年', body: '本文です', ownerName: '店主', imageUrl: null },
    galleryImages: ['https://example.com/g.jpg'],
    shopInfo: {
      hours: '9:00〜17:00',
      location: '屋台エリア3番',
      access: '',
      payment: '現金',
      period: '',
    },
  },
};

describe('ShopLpPageView', () => {
  it('全段がそろったLPを描く', async () => {
    const { container, root } = await renderLp(fullLp);
    const text = container.textContent ?? '';
    expect(text).toContain('たこ焼き屋');
    expect(text).toContain('焼きたて熱々');
    expect(text).toContain('銅板焼き');
    expect(text).toContain('お品書き');
    expect(text).toContain('たこ焼き8個');
    expect(text).toContain('600円');
    expect(text).toContain('500円');
    expect(text).toContain('クーポンで100円引き');
    expect(text).toContain('屋台歴20年');
    expect(text).toContain('ギャラリー');
    expect(text).toContain('出店情報');
    expect(text).toContain('屋台エリア3番');
    await act(async () => root.unmount());
  });

  it('空の段は見出しごと出ない', async () => {
    const thin: ExhibitorLpPage = {
      catchCopy: 'キャッチだけ',
      shop: emptyShopLpSlots(),
    };
    const { container, root } = await renderLp(thin);
    const text = container.textContent ?? '';
    expect(text).toContain('キャッチだけ');
    expect(text).not.toContain('お品書き');
    expect(text).not.toContain('ギャラリー');
    expect(text).not.toContain('出店情報');
    expect(text).not.toContain('こだわり');
    await act(async () => root.unmount());
  });
});
