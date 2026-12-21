'use client';

// components/ShopLpPageView.tsx
// 出店者ページのLP風描画（pageStyle: 'lp'、またはLPスロットに中身が
// あるとき）。2026-12-21 の LP モックの意匠で、スロット
// （lib/event-lp-page.ts）を段ごとに描く:
// ヒーロー（写真・店名・キャッチ・価格）→ こだわり3点 → お品書き →
// ストーリー → ギャラリー → 出店情報。
// 空の段は見出しごと出さない（pageStyle だけ 'lp' の薄いページでも
// 空セクションが出ない）。EVENT には出店者の個別ページが無いため、
// 来場者カタログの出店者グループを開いたときにクーポンの上へ出す
// （クーポン取得・チャットは画面側の既存導線が担う）。
// 見た目は app/globals.css の .lpp-* が担う。
import type { Locale } from '@/lib/i18n';
import { uiText } from '@/lib/ui-text';
import {
  lpCouponPricePair,
  type ExhibitorLpPage,
  type LpMenuItem,
} from '@/lib/event-lp-page';
import LpReveal from '@/components/LpReveal';

function fmtYen(locale: Locale, amount: number): string {
  const grouped = amount.toLocaleString('ja-JP');
  return locale === 'en' ? `¥${grouped}` : `${grouped}円`;
}

function fmtAmount(amount: number): string {
  return amount.toLocaleString('ja-JP');
}

function SectionHead({ eyebrow, title }: { eyebrow: string; title: string }) {
  return (
    <div className="lpp-sec-head">
      <p className="lpp-eyebrow">{eyebrow}</p>
      <h2 className="lpp-sec-title">{title}</h2>
      <div className="lpp-rule" />
    </div>
  );
}

function MenuPrice({ locale, item }: { locale: Locale; item: LpMenuItem }) {
  const { price, couponPrice } = item;
  if (price === null && couponPrice === null) return null;
  if (price !== null && couponPrice !== null && couponPrice < price) {
    return (
      <div className="lpp-menu-price">
        <span className="lpp-price-old">{fmtYen(locale, price)}</span>
        <span className="lpp-price-new lpp-menu-price-now">
          {fmtYen(locale, couponPrice)}
        </span>
        <span className="lpp-menu-off">
          {uiText(locale, 'lpCouponOff', {
            amount: fmtAmount(price - couponPrice),
          })}
        </span>
      </div>
    );
  }
  const shown = price ?? couponPrice;
  if (shown === null) return null;
  return (
    <div className="lpp-menu-price">
      <span className="lpp-price-new lpp-menu-price-now">
        {fmtYen(locale, shown)}
      </span>
    </div>
  );
}

export default function ShopLpPageView({
  locale,
  eventName,
  shopName,
  mainPhotoUrl,
  lpPage,
}: {
  locale: Locale;
  eventName?: string;
  shopName: string;
  /** 主写真（出店者の chatIconUrl）。未設定なら写真なしのヒーロー。 */
  mainPhotoUrl?: string | null;
  lpPage: ExhibitorLpPage;
}) {
  const shop = lpPage.shop;
  const catchCopy = lpPage.catchCopy.trim();
  const points = shop.sellingPoints.filter((p) => p.title.trim());
  const menuItems = shop.menuItems;
  const story =
    shop.story && (shop.story.quote.trim() || shop.story.body.trim())
      ? shop.story
      : null;
  const gallery = shop.galleryImages;
  const info = shop.shopInfo;
  const infoRows: { label: string; value: string }[] = [];
  if (info.hours.trim())
    infoRows.push({ label: uiText(locale, 'lpHours'), value: info.hours });
  if (info.location.trim())
    infoRows.push({ label: uiText(locale, 'lpLocation'), value: info.location });
  if (info.access.trim())
    infoRows.push({ label: uiText(locale, 'lpAccessLabel'), value: info.access });
  if (info.payment.trim())
    infoRows.push({ label: uiText(locale, 'lpPayment'), value: info.payment });
  if (info.period.trim())
    infoRows.push({ label: uiText(locale, 'lpPeriodLabel'), value: info.period });

  const pricePair = lpCouponPricePair(menuItems);
  const heroChips = [
    info.location.trim(),
    info.period.trim(),
    info.payment.trim(),
  ].filter((v): v is string => Boolean(v));
  const showMenuPriceNote = menuItems.some(
    (item) => item.price !== null || item.couponPrice !== null,
  );

  return (
    <div className="lpp-root">
      {/* ヒーロー */}
      <header className="lpp-hero">
        {mainPhotoUrl && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={mainPhotoUrl} alt="" className="lpp-hero-img" />
        )}
        <div className="lpp-hero-shade" />
        {eventName && (
          <div className="lpp-hero-top">
            <span className="lpp-hero-badge">{eventName}</span>
          </div>
        )}
        <div className="lpp-hero-body">
          <LpReveal>
            <h1 className="lpp-hero-title">{shopName}</h1>
          </LpReveal>
          {catchCopy && (
            <LpReveal delay={1}>
              <p className="lpp-hero-catch">{catchCopy}</p>
            </LpReveal>
          )}
          {heroChips.length > 0 && (
            <LpReveal delay={2}>
              <div className="lpp-hero-meta">
                {heroChips.map((chip, index) => (
                  <span key={index}>{chip}</span>
                ))}
              </div>
            </LpReveal>
          )}
          {pricePair && (
            <LpReveal delay={3}>
              <div className="lpp-hero-price">
                <span className="lpp-hero-price-now">
                  {fmtYen(locale, pricePair.couponPrice)}
                </span>
                {pricePair.price > pricePair.couponPrice && (
                  <>
                    <span className="lpp-hero-price-was">
                      {fmtYen(locale, pricePair.price)}
                    </span>
                    <span className="lpp-hero-price-note">
                      {uiText(locale, 'lpCouponOff', {
                        amount: fmtAmount(
                          pricePair.price - pricePair.couponPrice,
                        ),
                      })}
                    </span>
                  </>
                )}
              </div>
            </LpReveal>
          )}
        </div>
      </header>

      {/* こだわり3点 */}
      {points.length > 0 && (
        <LpReveal>
          <div
            className="lpp-points"
            style={{ gridTemplateColumns: `repeat(${points.length}, 1fr)` }}
          >
            {points.map((point, index) => (
              <div key={index} className="lpp-point">
                <p className="lpp-point-n">
                  POINT {String(index + 1).padStart(2, '0')}
                </p>
                <p className="lpp-point-t">{point.title}</p>
                {point.text && <p className="lpp-point-s">{point.text}</p>}
              </div>
            ))}
          </div>
        </LpReveal>
      )}

      {/* お品書き */}
      {menuItems.length > 0 && (
        <section className="lpp-sec">
          <LpReveal>
            <SectionHead
              eyebrow="MENU"
              title={uiText(locale, 'lpMenuTitle')}
            />
          </LpReveal>
          {menuItems.map((item, index) => (
            <LpReveal key={index}>
              <article className="lpp-menu-item">
                {item.imageUrl && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={item.imageUrl} alt="" className="lpp-menu-img" />
                )}
                <div className="lpp-menu-body">
                  <h3 className="lpp-menu-name">
                    {item.name}
                    {item.badge && (
                      <span className="lpp-tag">{item.badge}</span>
                    )}
                  </h3>
                  {item.description && (
                    <p className="lpp-menu-desc">{item.description}</p>
                  )}
                  <MenuPrice locale={locale} item={item} />
                </div>
              </article>
            </LpReveal>
          ))}
          {showMenuPriceNote && (
            <LpReveal>
              <p className="lpp-lead lpp-lead--note">
                {uiText(locale, 'lpMenuPriceNote')}
              </p>
            </LpReveal>
          )}
        </section>
      )}

      {/* ストーリー */}
      {story && (
        <section className="lpp-sec lpp-story">
          <LpReveal>
            <SectionHead
              eyebrow="STORY"
              title={uiText(locale, 'lpStoryTitle')}
            />
          </LpReveal>
          {story.imageUrl && (
            <LpReveal>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={story.imageUrl} alt="" className="lpp-story-img" />
            </LpReveal>
          )}
          {story.quote && (
            <LpReveal>
              <blockquote className="lpp-story-quote">{story.quote}</blockquote>
            </LpReveal>
          )}
          {story.body && (
            <LpReveal>
              <p className="lpp-lead">{story.body}</p>
            </LpReveal>
          )}
          {story.ownerName && (
            <LpReveal>
              <p className="lpp-story-owner">{story.ownerName}</p>
            </LpReveal>
          )}
        </section>
      )}

      {/* ギャラリー */}
      {gallery.length > 0 && (
        <section className="lpp-sec">
          <LpReveal>
            <SectionHead
              eyebrow="GALLERY"
              title={uiText(locale, 'lpGalleryTitle')}
            />
          </LpReveal>
          <div className="lpp-gallery">
            {gallery.map((url, index) => (
              <LpReveal
                key={index}
                delay={index === 0 ? 0 : 1}
                className={index === 0 ? 'lpp-gallery-wide' : undefined}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={url}
                  alt=""
                  className={
                    index === 0
                      ? 'lpp-gallery-img lpp-gallery-img--wide'
                      : 'lpp-gallery-img'
                  }
                />
              </LpReveal>
            ))}
          </div>
        </section>
      )}

      {/* 出店情報 */}
      {infoRows.length > 0 && (
        <section className="lpp-sec lpp-sec--tight">
          <LpReveal>
            <SectionHead
              eyebrow="INFORMATION"
              title={uiText(locale, 'lpShopInfoTitle')}
            />
          </LpReveal>
          <LpReveal>
            <dl className="lpp-info">
              {infoRows.map((row, index) => (
                <div key={index} className="lpp-info-row">
                  <dt className="lpp-info-dt">{row.label}</dt>
                  <dd className="lpp-info-dd">{row.value}</dd>
                </div>
              ))}
            </dl>
          </LpReveal>
        </section>
      )}
    </div>
  );
}
