// lib/event-lp-page.test.ts
// LPスロットの読み取り（寛容）・入力検証（厳密）・必須判定の検証。
import { describe, expect, it } from 'vitest';
import {
  hasShopLpContent,
  lpCouponPricePair,
  missingLpSlots,
  normalizeLpPageInput,
  parseLpPage,
  parsePageStyle,
} from './event-lp-page';

const fullLp = {
  catchCopy: '焼きたて熱々',
  shop: {
    sellingPoints: [{ title: '銅板焼き', text: '外はカリッと' }],
    menuItems: [
      {
        name: 'たこ焼き8個',
        description: '看板商品',
        price: 600,
        couponPrice: 500,
        imageUrl: 'https://example.com/a.jpg',
        badge: '人気No.1',
      },
    ],
    story: { quote: '屋台歴20年', body: '本文', ownerName: '店主', imageUrl: null },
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

describe('parseLpPage', () => {
  it('保存済みLPを読み取る', () => {
    const lp = parseLpPage(fullLp);
    expect(lp?.catchCopy).toBe('焼きたて熱々');
    expect(lp?.shop.menuItems[0].price).toBe(600);
    expect(hasShopLpContent(lp)).toBe(true);
  });

  it('中身の無い値は null（未設定扱い）', () => {
    expect(parseLpPage(null)).toBeNull();
    expect(parseLpPage({})).toBeNull();
    expect(parseLpPage({ catchCopy: '', shop: {} })).toBeNull();
  });

  it('https でない画像は外し、壊れた項目は落とす', () => {
    const lp = parseLpPage({
      catchCopy: 'キャッチ',
      shop: {
        menuItems: [
          { name: '品', price: 100, imageUrl: 'http://example.com/a.jpg' },
          { price: 100 },
          'broken',
        ],
        galleryImages: ['http://example.com/g.jpg', 'https://example.com/g.jpg'],
      },
    });
    expect(lp?.shop.menuItems).toHaveLength(1);
    expect(lp?.shop.menuItems[0].imageUrl).toBeNull();
    expect(lp?.shop.galleryImages).toEqual(['https://example.com/g.jpg']);
  });

  it('クーポン価格が元価格より大きい場合はクーポン価格を落とす', () => {
    const lp = parseLpPage({
      shop: { menuItems: [{ name: '品', price: 500, couponPrice: 600 }] },
    });
    expect(lp?.shop.menuItems[0].couponPrice).toBeNull();
  });
});

describe('normalizeLpPageInput', () => {
  it('正しい入力を保存形に整える', () => {
    const lp = normalizeLpPageInput(fullLp);
    expect(lp?.shop.menuItems[0].couponPrice).toBe(500);
    expect(missingLpSlots(lp)).toEqual([]);
  });

  it('空の入力は null', () => {
    expect(normalizeLpPageInput(null)).toBeNull();
    expect(normalizeLpPageInput({ catchCopy: '', shop: {} })).toBeNull();
  });

  it('文字数上限を超えると日本語エラーで弾く', () => {
    expect(() =>
      normalizeLpPageInput({ catchCopy: 'あ'.repeat(81) }),
    ).toThrow(/80文字以内/);
  });

  it('https でない画像URLを弾く', () => {
    expect(() =>
      normalizeLpPageInput({
        shop: { menuItems: [{ name: '品', imageUrl: 'http://example.com/a.jpg' }] },
      }),
    ).toThrow(/https:\/\//);
  });

  it('不正な価格を弾く', () => {
    expect(() =>
      normalizeLpPageInput({
        shop: { menuItems: [{ name: '品', price: -100 }] },
      }),
    ).toThrow();
    expect(() =>
      normalizeLpPageInput({
        shop: { menuItems: [{ name: '品', price: 100, couponPrice: 200 }] },
      }),
    ).toThrow();
  });

  it('件数上限を超えると弾く', () => {
    const items = Array.from({ length: 13 }, (_, i) => ({ name: `品${i}` }));
    expect(() => normalizeLpPageInput({ shop: { menuItems: items } })).toThrow();
  });
});

describe('missingLpSlots', () => {
  it('未設定では必須4項目が不足する', () => {
    expect(missingLpSlots(null)).toEqual([
      'キャッチコピー',
      'メニュー・価格',
      '営業時間',
      '出店場所',
    ]);
  });

  it('価格の無いメニューだけでは不足する', () => {
    const lp = normalizeLpPageInput({
      catchCopy: 'キャッチ',
      shop: {
        menuItems: [{ name: '品' }],
        shopInfo: { hours: '9:00〜17:00', location: '屋台エリア3番' },
      },
    });
    expect(missingLpSlots(lp)).toEqual(['メニュー・価格']);
  });
});

describe('lpCouponPricePair / parsePageStyle', () => {
  it('元価格とクーポン価格の組がある最初のメニューを返す', () => {
    const lp = parseLpPage(fullLp);
    expect(lpCouponPricePair(lp!.shop.menuItems)).toEqual({
      price: 600,
      couponPrice: 500,
    });
    expect(lpCouponPricePair([])).toBeNull();
  });

  it('pageStyle は lp のときだけ lp', () => {
    expect(parsePageStyle('lp')).toBe('lp');
    expect(parsePageStyle('standard')).toBe('standard');
    expect(parsePageStyle(undefined)).toBe('standard');
    expect(parsePageStyle('basic')).toBe('standard');
  });
});
