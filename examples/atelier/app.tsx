import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "../../runtime/hooks";
import { Card } from "../../runtime/components/primitives";
import { Checkbox, RadioGroup, Select, Switch } from "../../runtime/components/forms";
import { Divider } from "../../runtime/components/Divider";
import { TextArea } from "../../runtime/components/TextArea";
import { TextInput } from "../../runtime/components/TextInput";
import { readClipboardText, writeClipboardText } from "../../runtime/clipboard";
import {
  CATEGORIES,
  GIFT_WRAP_FEE,
  INITIAL_ORDERS,
  PRODUCTS,
  PROMO_CODES,
  SHIPPING_OPTIONS,
  cartReducer,
  chunkRows,
  computeCartTotals,
  filterAndSortProducts,
  formatMoney,
  getColorway,
  getProductById,
  type Category,
  type OrderRecord,
  type Product,
  type ShippingMethod,
} from "./data";
import {
  AMAZON_THEME,
  Badge,
  EmptyState,
  ProductArt,
  QuantityStepper,
  StarRating,
  StoreThemeContext,
  SubNavPill,
  useTheme,
} from "./components";

export type ShopView =
  | "shop"
  | "product"
  | "wishlist"
  | "cart"
  | "confirmation"
  | "orders"
  | "qa";

export const SHOP_STYLESHEET = `
  .atelier-root {
    --atelier-accent: #febd69;
    --atelier-bg: #e3e6e6;
    background-color: var(--atelier-bg);
  }
  .nav-pill[data-active="true"] {
    border-color: #ffffff;
  }
  .qa-box-content {
    box-sizing: content-box;
    width: 100px;
    height: 36px;
    padding: 8px;
    border-width: 2px;
    border-color: #007185;
    border-radius: 6px;
    background-color: #ebf5f7;
  }
  .qa-box-border {
    box-sizing: border-box;
    width: 120px;
    height: 56px;
    padding: 8px;
    border-width: 2px;
    border-color: #067d62;
    border-radius: 6px;
    background-color: #eaf7f3;
  }
  .qa-cascade-card[data-qa="active"] {
    border-color: #de7921;
    background-color: #fef6ed;
  }
  .qa-hidden-box {
    visibility: hidden;
    background-color: #cc0c39;
  }
  .qa-visible-child {
    visibility: visible;
    color: #067d62;
  }
  .qa-none-box {
    display: none;
  }
`;

function AmazonProductCard({
  product,
  selectedColorId,
  onSelectColor,
  isSaved,
  qtyInCart,
  onToggleSave,
  onAdd,
  onOpen,
}: {
  product: Product;
  selectedColorId: string;
  onSelectColor: (colorId: string) => void;
  isSaved: boolean;
  qtyInCart: number;
  onToggleSave: () => void;
  onAdd: () => void;
  onOpen: () => void;
}) {
  const theme = useTheme();
  const activeColor = getColorway(product, selectedColorId);
  const outOfStock = product.stock <= 0;
  const stageBg = "#f7f8f8";

  const badgeTone =
    product.badge === "SALE"
      ? "accent"
      : product.badge === "BESTSELLER"
        ? "warning"
        : product.badge === "LIMITED"
          ? "info"
          : product.badge === "LOW STOCK"
            ? "warning"
            : "success";

  return (
    <column
      key={product.id}
      style={{
        flexDirection: "column",
        flex: 1,
        borderRadius: 6,
        background: theme.surface,
        borderWidth: 1,
        borderColor: theme.border,
        overflow: "hidden",
      }}
    >
      {/* Artwork Stage */}
      <column
        onClick={onOpen}
        style={{
          flexDirection: "column",
          height: 170,
          padding: 12,
          background: stageBg,
          justifyContent: "space-between",
          cursor: "pointer",
        }}
      >
        <row
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            height: 24,
          }}
        >
          <row style={{ flexDirection: "row", flex: 1 }}>
            {product.badge ? <Badge label={product.badge} tone={badgeTone} /> : null}
          </row>
          <box
            onClick={() => onToggleSave()}
            style={{
              width: 28,
              height: 28,
              borderRadius: 14,
              background: isSaved ? theme.dealRedSoft : theme.surface,
              borderWidth: 1,
              borderColor: isSaved ? theme.dealRed : theme.border,
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
            }}
          >
            <p style={{ fontSize: 13, textAlign: "center", color: isSaved ? theme.dealRed : theme.inkMuted }}>
              {isSaved ? "♥" : "♡"}
            </p>
          </box>
        </row>

        <row
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            height: 106,
          }}
        >
          <ProductArt
            kind={product.art}
            bodyHex={activeColor.hex}
            accentHex={activeColor.accent}
            stageBg={stageBg}
            scale={0.94}
          />
        </row>

        <row style={{ flexDirection: "row", justifyContent: "center", gap: 6, height: 14 }}>
          {product.colorways.map((swatch) => {
            const active = swatch.id === activeColor.id;
            return (
              <box
                key={swatch.id}
                onClick={() => onSelectColor(swatch.id)}
                style={{
                  width: 14,
                  height: 14,
                  borderRadius: 7,
                  background: swatch.hex,
                  borderWidth: active ? 2 : 1,
                  borderColor: active ? theme.teal : "#adb1b8",
                  cursor: "pointer",
                }}
              />
            );
          })}
        </row>
      </column>

      {/* Card Metadata */}
      <column style={{ flexDirection: "column", padding: 14, gap: 6 }}>
        <row style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
          <p style={{ fontSize: 10, color: theme.teal }}>{product.brand}</p>
          <p style={{ fontSize: 12, color: theme.amazonBuyOrange }}>
            ★ {product.rating.toFixed(1)}
          </p>
        </row>

        <box onClick={onOpen} style={{ cursor: "pointer" }}>
          <p style={{ fontSize: 14, color: theme.ink }}>{product.name}</p>
        </box>

        <p style={{ fontSize: 11, color: theme.inkSecondary }}>
          {activeColor.name} • FREE delivery
        </p>

        <row
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            marginTop: 6,
          }}
        >
          <row style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1 }}>
            <p style={{ fontSize: 18, color: product.compareAtPrice ? theme.dealRed : theme.ink }}>
              {formatMoney(product.price)}
            </p>
            {product.compareAtPrice ? (
              <p style={{ fontSize: 12, color: theme.inkMuted }}>
                {formatMoney(product.compareAtPrice)}
              </p>
            ) : null}
          </row>

          <box
            onClick={outOfStock ? undefined : onAdd}
            style={{
              width: qtyInCart > 0 ? 104 : 94,
              height: 32,
              borderRadius: 16,
              background: outOfStock
                ? theme.surfaceElevated
                : qtyInCart > 0
                  ? theme.successSoft
                  : theme.amazonYellow,
              borderWidth: 1,
              borderColor: outOfStock
                ? theme.border
                : qtyInCart > 0
                  ? "#a3d9cb"
                  : theme.amazonYellowBorder,
              alignItems: "center",
              justifyContent: "center",
              cursor: outOfStock ? "default" : "pointer",
            }}
          >
            <p
              style={{
                fontSize: 12,
                textAlign: "center",
                color: outOfStock
                  ? theme.inkMuted
                  : qtyInCart > 0
                    ? theme.success
                    : theme.ink,
              }}
            >
              {outOfStock ? "Sold out" : qtyInCart > 0 ? `In Cart (${qtyInCart})` : "Add to Cart"}
            </p>
          </box>
        </row>
      </column>
    </column>
  );
}

export default function AtelierApp() {
  const theme = AMAZON_THEME;
  const searchInputId = useId();
  const [view, setView] = useState<ShopView>("shop");
  const [activeProductId, setActiveProductId] = useState<string>("kova-75");
  const [category, setCategory] = useState<Category>("All");
  const [searchQuery, setSearchQuery] = useState("");
  const [sort, setSort] = useState<"featured" | "price-asc" | "price-desc" | "rating">("featured");
  const [inStockOnly, setInStockOnly] = useState(false);
  const [priceRange, setPriceRange] = useState<"all" | "under150" | "150to350" | "over350">("all");
  const [selectedColors, setSelectedColors] = useState<Record<string, string>>({});
  const [detailQty, setDetailQty] = useState(1);
  const [wishlist, setWishlist] = useState<string[]>(["solis-h1", "frame-cam"]);
  const [cart, dispatchCart] = useReducer(cartReducer, {
    items: [
      { key: "kova-75:obsidian", productId: "kova-75", colorwayId: "obsidian", quantity: 1 },
    ],
    shippingMethod: "standard" as ShippingMethod,
    promoCode: null,
    giftWrap: false,
  });

  // Checkout state
  const [promoDraft, setPromoDraft] = useState("");
  const [recipient, setRecipient] = useState("Jordan Rivera");
  const [email, setEmail] = useState("jordan@atelier.dev");
  const [address, setAddress] = useState("742 Evergreen Way, Seattle, WA 98101");
  const [deliveryNote, setDeliveryNote] = useState("Ring studio buzzer #2.\nLeave inside parcel locker if away.");
  const [orders, setOrders] = useState<OrderRecord[]>(INITIAL_ORDERS);
  const [lastOrderId, setLastOrderId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ text: string; tone: "success" | "info" | "warning" } | null>(null);

  // QA Lab state
  const [qaSwitch, setQaSwitch] = useState(true);
  const [qaCheckbox, setQaCheckbox] = useState(true);
  const [qaLastKey, setQaLastKey] = useState("None yet");
  const [qaClipboard, setQaClipboard] = useState("Not read yet");
  const [qaItems, setQaItems] = useState(["Alpha token", "Beta token", "Gamma token"]);
  const mountCount = useRef(0);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    mountCount.current += 1;
    return () => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
    };
  }, []);

  const showToast = useCallback((text: string, tone: "success" | "info" | "warning" = "info") => {
    setToast({ text, tone });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 2600);
  }, []);

  const totals = useMemo(
    () => computeCartTotals(cart.items, cart.shippingMethod, cart.promoCode, cart.giftWrap),
    [cart.items, cart.shippingMethod, cart.promoCode, cart.giftWrap]
  );

  const visibleProducts = useMemo(
    () =>
      filterAndSortProducts(PRODUCTS, {
        category,
        query: searchQuery,
        inStockOnly,
        priceRange,
        sort,
      }),
    [category, searchQuery, inStockOnly, priceRange, sort]
  );

  const productRows = useMemo(() => chunkRows(visibleProducts, 3), [visibleProducts]);

  const getProductQtyInCart = useCallback(
    (productId: string) =>
      cart.items
        .filter((item) => item.productId === productId)
        .reduce((sum, item) => sum + item.quantity, 0),
    [cart.items]
  );

  const handleToggleWishlist = useCallback(
    (productId: string) => {
      const product = getProductById(productId);
      setWishlist((prev) => {
        if (prev.includes(productId)) {
          if (product) showToast(`Removed ${product.name} from Saved`, "info");
          return prev.filter((id) => id !== productId);
        }
        if (product) showToast(`Saved ${product.name}`, "success");
        return [productId, ...prev];
      });
    },
    [showToast]
  );

  const handleAddToCart = useCallback(
    (productId: string, colorwayId?: string, qty = 1) => {
      const product = getProductById(productId);
      if (!product || product.stock <= 0) return;
      const chosen = getColorway(product, colorwayId ?? selectedColors[productId]);
      dispatchCart({ type: "ADD", productId, colorwayId: chosen.id, quantity: qty });
      showToast(`Added ${qty}x ${product.name} (${chosen.name}) to Cart`, "success");
    },
    [selectedColors, showToast]
  );

  const handleApplyPromo = useCallback(
    (codeOverride?: string) => {
      const code = (codeOverride ?? promoDraft).trim().toUpperCase();
      if (!code) {
        dispatchCart({ type: "SET_PROMO", code: null });
        return;
      }
      const rule = PROMO_CODES.find((p) => p.code === code);
      if (!rule) {
        showToast(`Unknown code "${code}". Try HOLLOW20 or FREESHIP.`, "warning");
        return;
      }
      if (totals.subtotal < rule.minSubtotal) {
        showToast(`Code ${rule.code} requires ${formatMoney(rule.minSubtotal)} subtotal.`, "warning");
        return;
      }
      setPromoDraft(rule.code);
      dispatchCart({ type: "SET_PROMO", code: rule.code });
      showToast(`Applied ${rule.code} — ${rule.label}`, "success");
    },
    [promoDraft, totals.subtotal, showToast]
  );

  const handlePlaceOrder = useCallback(() => {
    if (!cart.items.length) return;
    if (!recipient.trim() || !address.trim()) {
      showToast("Please enter recipient name and shipping address.", "warning");
      return;
    }
    const orderId = `ATL-${Math.floor(10000 + Math.random() * 89999)}`;
    const newOrder: OrderRecord = {
      id: orderId,
      createdAt: "Dec 26, 2026",
      status: "PROCESSING",
      items: cart.items
        .map((item) => {
          const p = getProductById(item.productId);
          if (!p) return null;
          const cw = getColorway(p, item.colorwayId);
          return {
            productId: p.id,
            name: p.name,
            colorName: cw.name,
            colorHex: cw.hex,
            unitPrice: p.price,
            quantity: item.quantity,
          };
        })
        .filter((x): x is OrderRecord["items"][number] => x !== null),
      shippingMethod: cart.shippingMethod,
      recipient: recipient.trim(),
      address: address.trim(),
      note: deliveryNote.trim(),
      giftWrap: cart.giftWrap,
      promoCode: totals.appliedPromo?.code ?? null,
      subtotal: totals.subtotal,
      discount: totals.discount,
      shippingCost: totals.shippingCost,
      tax: totals.tax,
      total: totals.total,
    };
    setOrders((prev) => [newOrder, ...prev]);
    setLastOrderId(orderId);
    dispatchCart({ type: "CLEAR" });
    setPromoDraft("");
    setView("confirmation");
    showToast(`Order ${orderId} confirmed!`, "success");
  }, [cart, recipient, address, deliveryNote, totals, showToast]);

  const activeProduct = getProductById(activeProductId) ?? PRODUCTS[0];
  const activeProductColor = getColorway(activeProduct, selectedColors[activeProduct.id]);
  const showPromoStrip =
    view === "shop" && category === "All" && !searchQuery && !inStockOnly && priceRange === "all";

  return (
    <StoreThemeContext.Provider value={theme}>
      <column
        className="atelier-root"
        style={{
          flexDirection: "column",
          background: theme.bg,
          color: theme.ink,
          overflow: "hidden",
        }}
      >
        {/* AMAZON-STYLE PRIMARY TOP HEADER (#131921) */}
        <row
          style={{
            flexDirection: "row",
            height: 60,
            paddingX: 16,
            background: theme.headerTop,
            alignItems: "center",
            gap: 14,
          }}
        >
          {/* Logo */}
          <column
            onClick={() => setView("shop")}
            style={{
              flexDirection: "column",
              width: 112,
              cursor: "pointer",
              gap: 2,
            }}
          >
            <row style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
              <p style={{ fontSize: 20, color: "#ffffff" }}>atelier</p>
              <p style={{ fontSize: 11, color: theme.amazonOrange }}>.dev</p>
            </row>
            <box style={{ width: 64, height: 3, borderRadius: 2, background: theme.amazonOrange }} />
          </column>

          {/* Deliver to */}
          <column style={{ flexDirection: "column", width: 152, gap: 1 }}>
            <p style={{ fontSize: 11, color: "#cccccc" }}>Delivering to Seattle 98101</p>
            <p style={{ fontSize: 12, color: "#ffffff" }}>Studio Pickup Available</p>
          </column>

          {/* Amazon White Search Bar + Orange Go Button */}
          <row
            style={{
              flexDirection: "row",
              flex: 1,
              height: 40,
              borderRadius: 7,
              background: "#ffffff",
              overflow: "hidden",
              alignItems: "center",
            }}
          >
            <box
              onClick={() => {
                const idx = CATEGORIES.indexOf(category);
                setCategory(CATEGORIES[(idx + 1) % CATEGORIES.length]);
                setView("shop");
              }}
              style={{
                width: 82,
                height: 40,
                background: "#e6e6e6",
                alignItems: "center",
                borderRadius:7,
                justifyContent: "center",
                cursor: "pointer",
              }}
            >
              <p style={{ fontSize: 12, color: "#333333", textAlign: "center" }}>
                {category === "All" ? "All ▾" : `${category.slice(0, 7)} ▾`}
              </p>
            </box>
            <TextInput
              id={searchInputId}
              value={searchQuery}
              onChange={(text) => {
                setSearchQuery(text);
                if (view !== "shop") setView("shop");
              }}
              onSubmit={() => setView("shop")}
              placeholder="Search Atelier objects, brands, SKU..."
              style={{
                flex: 1,
                background: "#ffffff",
                borderWidth: 0,
                borderRadius: 0,
                color: "#0f1111",
                fontSize: 14,
                paddingY: 9,
              }}
            />
            {searchQuery ? (
              <box
                onClick={() => setSearchQuery("")}
                style={{
                  width: 32,
                  height: 40,
                  background: "#ffffff",
                  alignItems: "center",
                  justifyContent: "center",
                  cursor: "pointer",
                }}
              >
                <p style={{ fontSize: 15, color: "#565959", textAlign: "center" }}>×</p>
              </box>
            ) : null}
            <box
              onClick={() => setView("shop")}
              style={{
                width: 48,
                height: 40,
                background: theme.amazonOrange,
                alignItems: "center",
                borderRadius:7,
                justifyContent: "center",
                cursor: "pointer",
              }}
            >
              <p style={{ fontSize: 13, color: "#131921", textAlign: "center" }}>Go</p>
            </box>
          </row>

          {/* Account & Orders */}
          <column
            onClick={() => setView("wishlist")}
            style={{ flexDirection: "column", width: 112, cursor: "pointer", gap: 1 }}
          >
            <p style={{ fontSize: 11, color: "#cccccc" }}>Hello, Jordan</p>
            <p style={{ fontSize: 12, color: "#ffffff" }}>Saved ({wishlist.length})</p>
          </column>

          <column
            onClick={() => setView("orders")}
            style={{ flexDirection: "column", width: 100, cursor: "pointer", gap: 1 }}
          >
            <p style={{ fontSize: 11, color: "#cccccc" }}>Returns</p>
            <p style={{ fontSize: 12, color: "#ffffff" }}>Orders ({orders.length})</p>
          </column>

          {/* Amazon Cart Button */}
          <row
            id="nav-cart"
            onClick={() => setView("cart")}
            style={{
              flexDirection: "row",
              width: 124,
              height: 40,
              paddingX: 10,
              borderRadius: 4,
              background: view === "cart" ? "#232f3e" : theme.headerTop,
              borderWidth: 1,
              borderColor: view === "cart" ? theme.amazonOrange : theme.headerTop,
              alignItems: "center",
              justifyContent: "space-between",
              cursor: "pointer",
            }}
          >
            <box
              style={{
                width: 24,
                height: 24,
                borderRadius: 12,
                background: theme.amazonOrange,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <p style={{ fontSize: 12, color: "#131921", textAlign: "center" }}>
                {String(totals.itemCount)}
              </p>
            </box>
            <column style={{ flexDirection: "column", width: 72, gap: 0 }}>
              <p style={{ fontSize: 11, color: theme.amazonOrange }}>
                {formatMoney(totals.total)}
              </p>
              <p style={{ fontSize: 12, color: "#ffffff" }}>Cart</p>
            </column>
          </row>
        </row>

        {/* AMAZON SECONDARY SUB-NAV BAR (#232f3e) */}
        <row
          style={{
            flexDirection: "row",
            height: 38,
            paddingX: 16,
            background: theme.headerSub,
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <row style={{ flexDirection: "row", alignItems: "center", gap: 4, flex: 1 }}>
            <SubNavPill
              testId="nav-shop"
              label="≡ All"
              active={view === "shop" && category === "All"}
              onClick={() => {
                setCategory("All");
                setView("shop");
              }}
              width={64}
            />
            {(["Audio", "Keyboards", "Lighting", "Deskware", "Carry", "Wearables"] as const).map(
              (cat) => (
                <SubNavPill
                  key={cat}
                  label={cat}
                  active={view === "shop" && category === cat}
                  onClick={() => {
                    setCategory(cat);
                    setView("shop");
                  }}
                  width={cat === "Keyboards" ? 86 : 76}
                />
              )
            )}
            <SubNavPill
              testId="nav-wishlist"
              label={`Saved (${wishlist.length})`}
              active={view === "wishlist"}
              onClick={() => setView("wishlist")}
              width={86}
            />
            <SubNavPill
              testId="nav-orders"
              label={`Orders (${orders.length})`}
              active={view === "orders"}
              onClick={() => setView("orders")}
              width={90}
            />
            <SubNavPill
              testId="nav-qa"
              label="QA Lab"
              active={view === "qa"}
              onClick={() => setView("qa")}
              width={72}
            />
          </row>
          <box
            onClick={() => handleApplyPromo("HOLLOW20")}
            style={{
              width: 196,
              paddingY: 4,
              borderRadius: 4,
              background: "#37475a",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
            }}
          >
            <p style={{ fontSize: 11, color: theme.amazonOrange, textAlign: "center" }}>
              20% Off Code: HOLLOW20
            </p>
          </box>
        </row>

        {/* BODY WORKSPACE */}
        <row style={{ flexDirection: "row", flex: 1, alignItems: "stretch", overflow: "hidden" }}>
          {/* MAIN SCROLLABLE VIEWPORT */}
          <column
            id="main-scroll"
            style={{
              flexDirection: "column",
              flex: 1,
              overflow: "auto",
              padding: 18,
              gap: 16,
              background: theme.bg,
            }}
          >
            {/* ================= SHOP VIEW ================= */}
            {view === "shop" ? (
              <column style={{ flexDirection: "column", gap: 16 }}>
                {/* Amazon-style 5-Card Vibrant Promo Strip */}
                {showPromoStrip ? (
                  <row style={{ flexDirection: "row", gap: 12, height: 224, alignItems: "stretch" }}>
                    {/* Card 1: Prime Blue */}
                    <column
                      onClick={() => setCategory("Audio")}
                      style={{
                        flexDirection: "column",
                        flex: 1,
                        padding: 16,
                        backgroundGradient: { from: "#0066ff", to: "#003ea8", direction: "vertical" },
                        justifyContent: "space-between",
                        cursor: "pointer",
                      }}
                    >
                      <column style={{ flexDirection: "column", gap: 6 }}>
                        <p style={{ fontSize: 11, color: "#cce0ff" }}>New benefit for members</p>
                        <p style={{ fontSize: 20, color: "#ffffff" }}>$0 Express Delivery</p>
                        <box
                          style={{
                            width: 96,
                            paddingY: 5,
                            borderRadius: 14,
                            background: theme.amazonYellow,
                            alignItems: "center",
                          }}
                        >
                          <p style={{ fontSize: 11, color: "#0f1111", textAlign: "center" }}>Join Prime</p>
                        </box>
                      </column>
                      <row style={{ flexDirection: "row", justifyContent: "center" }}>
                        <ProductArt kind="speaker" bodyHex="#233044" accentHex="#ffd814" stageBg="#0044b8" scale={0.78} />
                      </row>
                    </column>

                    {/* Card 2: Winter Sale Ice */}
                    <column
                      onClick={() => setCategory("Wearables")}
                      style={{
                        flexDirection: "column",
                        flex: 1,
                        padding: 16,
                        backgroundGradient: { from: "#d5effb", to: "#9cd6f0", direction: "vertical" },
                        justifyContent: "space-between",
                        cursor: "pointer",
                      }}
                    >
                      <column style={{ flexDirection: "column", gap: 4 }}>
                        <p style={{ fontSize: 11, color: "#1c4a63" }}>Winter Sale</p>
                        <p style={{ fontSize: 20, color: "#0f1111" }}>Up to 35% off styles</p>
                      </column>
                      <row style={{ flexDirection: "row", justifyContent: "center" }}>
                        <ProductArt kind="hoodie" bodyHex="#2f473e" accentHex="#ff9900" stageBg="#a8dcf4" scale={0.82} />
                      </row>
                    </column>

                    {/* Card 3: Audio Mint */}
                    <column
                      onClick={() => setCategory("Audio")}
                      style={{
                        flexDirection: "column",
                        flex: 1,
                        padding: 16,
                        backgroundGradient: { from: "#d5f5ec", to: "#9ae3cf", direction: "vertical" },
                        justifyContent: "space-between",
                        cursor: "pointer",
                      }}
                    >
                      <column style={{ flexDirection: "column", gap: 4 }}>
                        <p style={{ fontSize: 11, color: "#135243" }}>Studio Audio Week</p>
                        <p style={{ fontSize: 20, color: "#0f1111" }}>Planar and ANC drops</p>
                      </column>
                      <row style={{ flexDirection: "row", justifyContent: "center" }}>
                        <ProductArt kind="headphones" bodyHex="#353b4a" accentHex="#007185" stageBg="#a5e6d4" scale={0.82} />
                      </row>
                    </column>

                    {/* Card 4: Lighting Lavender */}
                    <column
                      onClick={() => setCategory("Lighting")}
                      style={{
                        flexDirection: "column",
                        flex: 1,
                        padding: 16,
                        backgroundGradient: { from: "#eee0fc", to: "#d1b3f5", direction: "vertical" },
                        justifyContent: "space-between",
                        cursor: "pointer",
                      }}
                    >
                      <column style={{ flexDirection: "column", gap: 4 }}>
                        <p style={{ fontSize: 11, color: "#4d277a" }}>Get 2027-ready</p>
                        <p style={{ fontSize: 20, color: "#0f1111" }}>CRI 97+ desk lighting</p>
                      </column>
                      <row style={{ flexDirection: "row", justifyContent: "center" }}>
                        <ProductArt kind="lamp" bodyHex="#2c313b" accentHex="#f59e0b" stageBg="#d7bdf7" scale={0.82} />
                      </row>
                    </column>

                    {/* Card 5: Electric Purple Flash Finds */}
                    <column
                      onClick={() => {
                        setActiveProductId("kova-75");
                        setView("product");
                      }}
                      style={{
                        flexDirection: "column",
                        flex: 1,
                        padding: 16,
                        backgroundGradient: { from: "#6415eb", to: "#3d079e", direction: "vertical" },
                        justifyContent: "space-between",
                        cursor: "pointer",
                      }}
                    >
                      <column style={{ flexDirection: "column", gap: 4 }}>
                        <p style={{ fontSize: 11, color: "#e9d5ff" }}>New price drop</p>
                        <p style={{ fontSize: 20, color: "#ffffff" }}>Shop studio flash finds</p>
                      </column>
                      <row style={{ flexDirection: "row", justifyContent: "center" }}>
                        <ProductArt kind="keyboard" bodyHex="#2c3342" accentHex="#ffd814" stageBg="#460bb4" scale={0.84} />
                      </row>
                    </column>
                  </row>
                ) : null}

                {/* Filter & Sort Strip (White Amazon Toolbar Card) */}
                <row
                  style={{
                    flexDirection: "row",
                    paddingX: 16,
                    paddingY: 12,
                    borderRadius: 6,
                    background: theme.surface,
                    borderWidth: 1,
                    borderColor: theme.border,
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 12,
                  }}
                >
                  <column style={{ flexDirection: "column", flex: 1, gap: 2 }}>
                    <p style={{ fontSize: 18, color: theme.ink }}>
                      {category === "All" ? "Keep shopping for" : `${category} Picks`}
                    </p>
                    <p style={{ fontSize: 12, color: theme.inkSecondary }}>
                      {visibleProducts.length} result{visibleProducts.length === 1 ? "" : "s"}
                      {searchQuery ? ` for "${searchQuery}"` : ""}
                    </p>
                  </column>

                  {/* Price quick chips */}
                  <row style={{ flexDirection: "row", gap: 6, alignItems: "center", width: 320 }}>
                    {(
                      [
                        { id: "all", label: "All", w: 46 },
                        { id: "under150", label: "<$150", w: 62 },
                        { id: "150to350", label: "$150-$350", w: 88 },
                        { id: "over350", label: "$350+", w: 62 },
                      ] as const
                    ).map((opt) => {
                      const active = priceRange === opt.id;
                      return (
                        <box
                          key={opt.id}
                          onClick={() => setPriceRange(opt.id)}
                          style={{
                            width: opt.w,
                            paddingY: 6,
                            borderRadius: 14,
                            background: active ? theme.infoSoft : theme.surfaceElevated,
                            borderWidth: 1,
                            borderColor: active ? theme.teal : theme.border,
                            alignItems: "center",
                            cursor: "pointer",
                          }}
                        >
                          <p
                            style={{
                              fontSize: 11,
                              textAlign: "center",
                              color: active ? theme.teal : theme.inkSecondary,
                            }}
                          >
                            {opt.label}
                          </p>
                        </box>
                      );
                    })}
                  </row>

                  {/* In-stock toggle */}
                  <row
                    onClick={() => setInStockOnly(!inStockOnly)}
                    style={{
                      flexDirection: "row",
                      width: 112,
                      paddingY: 6,
                      paddingX: 10,
                      borderRadius: 14,
                      background: inStockOnly ? theme.successSoft : theme.surfaceElevated,
                      borderWidth: 1,
                      borderColor: inStockOnly ? "#a3d9cb" : theme.border,
                      alignItems: "center",
                      justifyContent: "center",
                      cursor: "pointer",
                    }}
                  >
                    <p
                      style={{
                        fontSize: 11,
                        textAlign: "center",
                        color: inStockOnly ? theme.success : theme.inkSecondary,
                      }}
                    >
                      {inStockOnly ? "✓ In Stock" : "In Stock Only"}
                    </p>
                  </row>

                  <Select
                    value={sort}
                    onChange={(value) => setSort(value as typeof sort)}
                    width={170}
                    style={{ background: theme.surfaceElevated, borderColor: theme.border, color: theme.ink }}
                    options={[
                      { label: "Sort: Featured", value: "featured" },
                      { label: "Price: Low to High", value: "price-asc" },
                      { label: "Price: High to Low", value: "price-desc" },
                      { label: "Avg. Customer Review", value: "rating" },
                    ]}
                  />
                </row>

                {/* Product Grid */}
                {productRows.length === 0 ? (
                  <EmptyState
                    title="No matching objects"
                    message="Try clearing your search or widening your category and price filters."
                    actionLabel="Show All Objects"
                    onAction={() => {
                      setCategory("All");
                      setSearchQuery("");
                      setInStockOnly(false);
                      setPriceRange("all");
                    }}
                  />
                ) : (
                  <column style={{ flexDirection: "column", gap: 14 }}>
                    {productRows.map((rowItems, rowIndex) => (
                      <row key={rowIndex} style={{ flexDirection: "row", gap: 14 }}>
                        {rowItems.map((product) => (
                          <AmazonProductCard
                            key={product.id}
                            product={product}
                            selectedColorId={selectedColors[product.id] ?? product.colorways[0].id}
                            onSelectColor={(colorId) =>
                              setSelectedColors((prev) => ({ ...prev, [product.id]: colorId }))
                            }
                            isSaved={wishlist.includes(product.id)}
                            qtyInCart={getProductQtyInCart(product.id)}
                            onToggleSave={() => handleToggleWishlist(product.id)}
                            onAdd={() => handleAddToCart(product.id)}
                            onOpen={() => {
                              setActiveProductId(product.id);
                              setDetailQty(1);
                              setView("product");
                            }}
                          />
                        ))}
                        {rowItems.length < 3
                          ? Array.from({ length: 3 - rowItems.length }).map((_, fillerIdx) => (
                              <box key={`filler-${fillerIdx}`} style={{ flex: 1 }} />
                            ))
                          : null}
                      </row>
                    ))}
                  </column>
                )}

                {/* Footer */}
                <row
                  style={{
                    flexDirection: "row",
                    padding: 14,
                    borderRadius: 6,
                    background: theme.headerSub,
                    justifyContent: "space-between",
                    alignItems: "center",
                  }}
                >
                  <p style={{ fontSize: 12, color: "#ffffff" }}>
                    ATELIER • Native Desktop Storefront powered by Project Hollow
                  </p>
                  <p style={{ fontSize: 11, color: "#cccccc" }}>
                    Promo: HOLLOW20 (20% off) • FREESHIP (Free Express)
                  </p>
                </row>
              </column>
            ) : null}

            {/* ================= PRODUCT DETAIL VIEW ================= */}
            {view === "product" ? (
              <column style={{ flexDirection: "column", gap: 16 }}>
                <row style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                  <box
                    onClick={() => setView("shop")}
                    style={{
                      width: 154,
                      paddingY: 8,
                      borderRadius: 6,
                      background: theme.surface,
                      borderWidth: 1,
                      borderColor: theme.borderStrong,
                      alignItems: "center",
                      cursor: "pointer",
                    }}
                  >
                    <p style={{ fontSize: 12, color: theme.teal, textAlign: "center" }}>← Back to results</p>
                  </box>
                  <p style={{ fontSize: 12, color: theme.inkSecondary }}>
                    {activeProduct.category} › {activeProduct.sku}
                  </p>
                </row>

                <row style={{ flexDirection: "row", gap: 20, alignItems: "flex-start" }}>
                  {/* Art Stage */}
                  <column
                    style={{
                      flexDirection: "column",
                      flex: 1,
                      height: 360,
                      borderRadius: 8,
                      background: theme.surface,
                      borderWidth: 1,
                      borderColor: theme.border,
                      padding: 24,
                      justifyContent: "space-between",
                    }}
                  >
                    <row style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                      <Badge label={activeProduct.brand} tone="info" />
                      {activeProduct.badge ? <Badge label={activeProduct.badge} tone="accent" /> : null}
                    </row>
                    <row style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", height: 220 }}>
                      <ProductArt
                        kind={activeProduct.art}
                        bodyHex={activeProductColor.hex}
                        accentHex={activeProductColor.accent}
                        stageBg={theme.surface}
                        scale={1.85}
                      />
                    </row>
                    <row style={{ flexDirection: "row", justifyContent: "center", gap: 10 }}>
                      {activeProduct.colorways.map((cw) => {
                        const selected = cw.id === activeProductColor.id;
                        return (
                          <row
                            key={cw.id}
                            onClick={() =>
                              setSelectedColors((prev) => ({ ...prev, [activeProduct.id]: cw.id }))
                            }
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 6,
                              paddingX: 10,
                              paddingY: 6,
                              borderRadius: 6,
                              background: selected ? theme.infoSoft : theme.surfaceElevated,
                              borderWidth: 1,
                              borderColor: selected ? theme.teal : theme.border,
                              cursor: "pointer",
                            }}
                          >
                            <box style={{ width: 12, height: 12, borderRadius: 6, background: cw.hex }} />
                            <p style={{ fontSize: 11, color: theme.ink }}>{cw.name}</p>
                          </row>
                        );
                      })}
                    </row>
                  </column>

                  {/* Buy Box */}
                  <column
                    style={{
                      flexDirection: "column",
                      width: 410,
                      padding: 20,
                      borderRadius: 8,
                      background: theme.surface,
                      borderWidth: 1,
                      borderColor: theme.border,
                      gap: 12,
                    }}
                  >
                    <p style={{ fontSize: 24, color: theme.ink }}>{activeProduct.name}</p>
                    <StarRating rating={activeProduct.rating} count={activeProduct.reviewCount} />
                    <Divider color={theme.divider} />
                    <row style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                      <p style={{ fontSize: 26, color: activeProduct.compareAtPrice ? theme.dealRed : theme.ink }}>
                        {formatMoney(activeProduct.price)}
                      </p>
                      {activeProduct.compareAtPrice ? (
                        <p style={{ fontSize: 14, color: theme.inkMuted }}>
                          List: {formatMoney(activeProduct.compareAtPrice)}
                        </p>
                      ) : null}
                      <Badge
                        label={
                          activeProduct.stock <= 0
                            ? "OUT OF STOCK"
                            : activeProduct.stock <= 5
                              ? `ONLY ${activeProduct.stock} LEFT`
                              : "IN STOCK"
                        }
                        tone={activeProduct.stock <= 0 ? "warning" : activeProduct.stock <= 5 ? "warning" : "success"}
                      />
                    </row>
                    <p style={{ fontSize: 13, color: theme.inkSecondary, height: 54 }}>
                      {activeProduct.description}
                    </p>
                    <column style={{ flexDirection: "column", gap: 6 }}>
                      <p style={{ fontSize: 11, color: theme.inkSecondary }}>Colorway</p>
                      <RadioGroup
                        direction="row"
                        value={activeProductColor.id}
                        onChange={(colorId) =>
                          setSelectedColors((prev) => ({ ...prev, [activeProduct.id]: colorId }))
                        }
                        options={activeProduct.colorways.map((cw) => ({
                          label: cw.name,
                          value: cw.id,
                        }))}
                      />
                    </column>
                    <row style={{ flexDirection: "row", gap: 10, alignItems: "center", marginTop: 4 }}>
                      <QuantityStepper
                        value={detailQty}
                        onChange={setDetailQty}
                        max={Math.max(1, activeProduct.stock)}
                      />
                      <box
                        onClick={
                          activeProduct.stock > 0
                            ? () => handleAddToCart(activeProduct.id, activeProductColor.id, detailQty)
                            : undefined
                        }
                        style={{
                          flex: 1,
                          height: 38,
                          borderRadius: 19,
                          background: activeProduct.stock > 0 ? theme.amazonYellow : theme.surfaceElevated,
                          borderWidth: 1,
                          borderColor: activeProduct.stock > 0 ? theme.amazonYellowBorder : theme.border,
                          alignItems: "center",
                          justifyContent: "center",
                          cursor: activeProduct.stock > 0 ? "pointer" : "default",
                        }}
                      >
                        <p style={{ fontSize: 13, textAlign: "center", color: activeProduct.stock > 0 ? theme.ink : theme.inkMuted }}>
                          {activeProduct.stock > 0
                            ? `Add to Cart • ${formatMoney(activeProduct.price * detailQty)}`
                            : "Out of Stock"}
                        </p>
                      </box>
                      <box
                        onClick={() => handleToggleWishlist(activeProduct.id)}
                        style={{
                          width: 40,
                          height: 38,
                          borderRadius: 19,
                          background: wishlist.includes(activeProduct.id) ? theme.dealRedSoft : theme.surfaceElevated,
                          borderWidth: 1,
                          borderColor: wishlist.includes(activeProduct.id) ? theme.dealRed : theme.borderStrong,
                          alignItems: "center",
                          justifyContent: "center",
                          cursor: "pointer",
                        }}
                      >
                        <p style={{ fontSize: 16, textAlign: "center", color: wishlist.includes(activeProduct.id) ? theme.dealRed : theme.ink }}>
                          {wishlist.includes(activeProduct.id) ? "♥" : "♡"}
                        </p>
                      </box>
                    </row>
                    <Card padding={14} gap={6} style={{ background: theme.surfaceElevated, borderColor: theme.border }}>
                      <p style={{ fontSize: 11, color: theme.inkSecondary }}>TECHNICAL DETAILS</p>
                      {activeProduct.specs.map((spec) => (
                        <row key={spec.label} style={{ flexDirection: "row", justifyContent: "space-between" }}>
                          <p style={{ fontSize: 12, color: theme.inkSecondary }}>{spec.label}</p>
                          <p style={{ fontSize: 12, color: theme.ink }}>{spec.value}</p>
                        </row>
                      ))}
                    </Card>
                  </column>
                </row>

                <column style={{ flexDirection: "column", gap: 10 }}>
                  <p style={{ fontSize: 18, color: theme.ink }}>Customer reviews</p>
                  <row style={{ flexDirection: "row", gap: 14 }}>
                    {activeProduct.reviews.map((review) => (
                      <Card key={review.id} padding={16} gap={6} style={{ flex: 1, background: theme.surface, borderColor: theme.border }}>
                        <row style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                          <p style={{ fontSize: 13, color: theme.ink }}>{review.author}</p>
                          <p style={{ fontSize: 11, color: theme.inkMuted }}>{review.date}</p>
                        </row>
                        <p style={{ fontSize: 12, color: theme.amazonBuyOrange }}>
                          {"★".repeat(review.rating)}{"☆".repeat(5 - review.rating)}
                        </p>
                        <p style={{ fontSize: 13, color: theme.ink }}>{review.title}</p>
                        <p style={{ fontSize: 12, color: theme.inkSecondary, height: 34 }}>{review.body}</p>
                      </Card>
                    ))}
                  </row>
                </column>
              </column>
            ) : null}

            {/* ================= WISHLIST VIEW ================= */}
            {view === "wishlist" ? (
              <column style={{ flexDirection: "column", gap: 16 }}>
                <row style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                  <column style={{ flexDirection: "column", flex: 1, gap: 2 }}>
                    <p style={{ fontSize: 22, color: theme.ink }}>Your Saved Lists</p>
                    <p style={{ fontSize: 12, color: theme.inkSecondary }}>
                      {wishlist.length} item{wishlist.length === 1 ? "" : "s"} saved for later
                    </p>
                  </column>
                  {wishlist.length > 0 ? (
                    <box
                      onClick={() => {
                        setWishlist([]);
                        showToast("Cleared saved objects", "info");
                      }}
                      style={{
                        width: 124,
                        height: 36,
                        borderRadius: 18,
                        background: theme.surface,
                        borderWidth: 1,
                        borderColor: theme.borderStrong,
                        alignItems: "center",
                        justifyContent: "center",
                        cursor: "pointer",
                      }}
                    >
                      <p style={{ fontSize: 12, color: theme.ink, textAlign: "center" }}>Clear Saved</p>
                    </box>
                  ) : null}
                </row>

                {wishlist.length === 0 ? (
                  <EmptyState
                    title="Your saved list is empty"
                    message="Tap the heart icon on any object to bookmark it here."
                    actionLabel="Browse Catalog"
                    onAction={() => setView("shop")}
                  />
                ) : (
                  <column style={{ flexDirection: "column", gap: 14 }}>
                    {chunkRows(
                      wishlist
                        .map((id) => getProductById(id))
                        .filter((p): p is Product => Boolean(p)),
                      3
                    ).map((rowItems, rowIndex) => (
                      <row key={rowIndex} style={{ flexDirection: "row", gap: 14 }}>
                        {rowItems.map((product) => (
                          <AmazonProductCard
                            key={product.id}
                            product={product}
                            selectedColorId={selectedColors[product.id] ?? product.colorways[0].id}
                            onSelectColor={(colorId) =>
                              setSelectedColors((prev) => ({ ...prev, [product.id]: colorId }))
                            }
                            isSaved
                            qtyInCart={getProductQtyInCart(product.id)}
                            onToggleSave={() => handleToggleWishlist(product.id)}
                            onAdd={() => handleAddToCart(product.id)}
                            onOpen={() => {
                              setActiveProductId(product.id);
                              setDetailQty(1);
                              setView("product");
                            }}
                          />
                        ))}
                        {rowItems.length < 3
                          ? Array.from({ length: 3 - rowItems.length }).map((_, i) => (
                              <box key={`wf-${i}`} style={{ flex: 1 }} />
                            ))
                          : null}
                      </row>
                    ))}
                  </column>
                )}
              </column>
            ) : null}

            {/* ================= CART & CHECKOUT VIEW ================= */}
            {view === "cart" ? (
              <column style={{ flexDirection: "column", gap: 16 }}>
                <row style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 16 }}>
                  <column style={{ flexDirection: "column", flex: 1, gap: 2 }}>
                    <p style={{ fontSize: 22, color: theme.ink }}>Shopping Bag and Checkout</p>
                    <p style={{ fontSize: 12, color: theme.inkSecondary }}>
                      {totals.itemCount} unit{totals.itemCount === 1 ? "" : "s"} ready to ship
                    </p>
                  </column>
                  <box
                    onClick={() => setView("shop")}
                    style={{
                      width: 184,
                      height: 36,
                      borderRadius: 18,
                      background: theme.surface,
                      borderWidth: 1,
                      borderColor: theme.borderStrong,
                      alignItems: "center",
                      justifyContent: "center",
                      cursor: "pointer",
                    }}
                  >
                    <p style={{ fontSize: 12, color: theme.ink, textAlign: "center" }}>
                      ← Continue Shopping
                    </p>
                  </box>
                </row>

                {cart.items.length === 0 ? (
                  <EmptyState
                    title="Your Atelier Cart is empty"
                    message="Explore our curated hardware, lighting, and carry objects to get started."
                    actionLabel="Explore Catalog"
                    onAction={() => setView("shop")}
                  />
                ) : (
                  <row style={{ flexDirection: "row", gap: 18, alignItems: "flex-start" }}>
                    {/* Left Column */}
                    <column style={{ flexDirection: "column", flex: 1, gap: 16 }}>
                      <Card padding={16} gap={12} style={{ background: theme.surface, borderColor: theme.border, borderRadius: 8 }}>
                        <row style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                          <p style={{ fontSize: 16, color: theme.ink }}>Shopping Cart</p>
                          <box
                            onClick={() => dispatchCart({ type: "CLEAR" })}
                            style={{
                              width: 82,
                              height: 28,
                              borderRadius: 14,
                              background: theme.surfaceElevated,
                              borderWidth: 1,
                              borderColor: theme.borderStrong,
                              alignItems: "center",
                              justifyContent: "center",
                              cursor: "pointer",
                            }}
                          >
                            <p style={{ fontSize: 11, color: theme.ink, textAlign: "center" }}>Clear all</p>
                          </box>
                        </row>

                        <column
                          id="cart-items-scroll"
                          style={{
                            flexDirection: "column",
                            maxHeight: 280,
                            overflow: "auto",
                            gap: 10,
                          }}
                        >
                          {cart.items.map((item) => {
                            const product = getProductById(item.productId);
                            if (!product) return null;
                            const cw = getColorway(product, item.colorwayId);
                            return (
                              <row
                                key={item.key}
                                style={{
                                  flexDirection: "row",
                                  padding: 12,
                                  borderRadius: 8,
                                  background: theme.surfaceElevated,
                                  borderWidth: 1,
                                  borderColor: theme.border,
                                  alignItems: "center",
                                  gap: 14,
                                }}
                              >
                                <box
                                  onClick={() => {
                                    setActiveProductId(product.id);
                                    setView("product");
                                  }}
                                  style={{
                                    width: 82,
                                    height: 60,
                                    borderRadius: 6,
                                    background: theme.surface,
                                    borderWidth: 1,
                                    borderColor: theme.border,
                                    alignItems: "center",
                                    justifyContent: "center",
                                    cursor: "pointer",
                                  }}
                                >
                                  <ProductArt
                                    kind={product.art}
                                    bodyHex={cw.hex}
                                    accentHex={cw.accent}
                                    stageBg={theme.surface}
                                    scale={0.44}
                                  />
                                </box>
                                <column style={{ flexDirection: "column", flex: 1, gap: 4 }}>
                                  <p style={{ fontSize: 14, color: theme.ink }}>{product.name}</p>
                                  <row style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                                    <box style={{ width: 8, height: 8, borderRadius: 4, background: cw.hex }} />
                                    <p style={{ fontSize: 11, color: theme.success }}>
                                      In Stock • {cw.name} • {formatMoney(product.price)} each
                                    </p>
                                  </row>
                                </column>
                                <QuantityStepper
                                  value={item.quantity}
                                  min={0}
                                  onChange={(next) =>
                                    dispatchCart({ type: "SET_QTY", key: item.key, quantity: next })
                                  }
                                />
                                <p style={{ fontSize: 15, color: theme.ink, width: 72, textAlign: "right" }}>
                                  {formatMoney(product.price * item.quantity)}
                                </p>
                                <box
                                  onClick={() => dispatchCart({ type: "REMOVE", key: item.key })}
                                  style={{
                                    width: 30,
                                    height: 30,
                                    borderRadius: 15,
                                    background: theme.surface,
                                    borderWidth: 1,
                                    borderColor: theme.borderStrong,
                                    alignItems: "center",
                                    justifyContent: "center",
                                    cursor: "pointer",
                                  }}
                                >
                                  <p style={{ fontSize: 14, color: theme.ink, textAlign: "center" }}>×</p>
                                </box>
                              </row>
                            );
                          })}
                        </column>
                      </Card>

                      {/* Shipping & Delivery */}
                      <Card padding={18} gap={14} style={{ background: theme.surface, borderColor: theme.border, borderRadius: 8 }}>
                        <p style={{ fontSize: 16, color: theme.ink }}>Shipping and Delivery</p>
                        <row style={{ flexDirection: "row", gap: 12 }}>
                          <column style={{ flexDirection: "column", flex: 1, gap: 6 }}>
                            <p style={{ fontSize: 11, color: theme.inkSecondary }}>FULL NAME</p>
                            <TextInput
                              value={recipient}
                              onChange={setRecipient}
                              placeholder="Recipient name"
                              style={{ background: "#ffffff", borderColor: theme.borderStrong, color: theme.ink }}
                            />
                          </column>
                          <column style={{ flexDirection: "column", flex: 1, gap: 6 }}>
                            <p style={{ fontSize: 11, color: theme.inkSecondary }}>EMAIL</p>
                            <TextInput
                              value={email}
                              onChange={setEmail}
                              placeholder="name@example.com"
                              style={{ background: "#ffffff", borderColor: theme.borderStrong, color: theme.ink }}
                            />
                          </column>
                        </row>
                        <column style={{ flexDirection: "column", gap: 6 }}>
                          <p style={{ fontSize: 11, color: theme.inkSecondary }}>STREET ADDRESS</p>
                          <TextInput
                            value={address}
                            onChange={setAddress}
                            placeholder="Street, city, state, postal"
                            style={{ background: "#ffffff", borderColor: theme.borderStrong, color: theme.ink }}
                          />
                        </column>
                        <column style={{ flexDirection: "column", gap: 6 }}>
                          <p style={{ fontSize: 11, color: theme.inkSecondary }}>SHIPPING METHOD</p>
                          <RadioGroup
                            value={cart.shippingMethod}
                            onChange={(method) =>
                              dispatchCart({ type: "SET_SHIPPING", method: method as ShippingMethod })
                            }
                            options={SHIPPING_OPTIONS.map((opt) => ({
                              label: `${opt.label} — ${opt.cost === 0 ? "FREE" : formatMoney(opt.cost)} (${opt.eta})`,
                              value: opt.id,
                            }))}
                          />
                        </column>
                        <Checkbox
                          checked={cart.giftWrap}
                          onChange={(enabled) => dispatchCart({ type: "SET_GIFT_WRAP", enabled })}
                        >
                          Add studio linen gift wrap (+{formatMoney(GIFT_WRAP_FEE)})
                        </Checkbox>
                        <column style={{ flexDirection: "column", gap: 6 }}>
                          <p style={{ fontSize: 11, color: theme.inkSecondary }}>DELIVERY INSTRUCTIONS</p>
                          <TextArea
                            value={deliveryNote}
                            onChange={setDeliveryNote}
                            height={86}
                            placeholder="Gate code, drop-off spot, gift note..."
                            style={{ background: "#ffffff", borderColor: theme.borderStrong, color: theme.ink }}
                          />
                        </column>
                      </Card>
                    </column>

                    {/* Right Column: Order Summary */}
                    <Card
                      padding={20}
                      gap={14}
                      style={{ width: 340, background: theme.surface, borderColor: theme.border, borderRadius: 8 }}
                    >
                      <p style={{ fontSize: 17, color: theme.ink }}>Order Summary</p>

                      <column style={{ flexDirection: "column", gap: 8 }}>
                        <p style={{ fontSize: 10, color: theme.inkSecondary }}>
                          PROMO CODE (HOLLOW20 OR FREESHIP)
                        </p>
                        <row style={{ flexDirection: "row", gap: 8 }}>
                          <TextInput
                            value={promoDraft}
                            onChange={setPromoDraft}
                            placeholder="Enter code"
                            style={{ flex: 1, background: "#ffffff", borderColor: theme.borderStrong, color: theme.ink }}
                          />
                          <box
                            onClick={() => handleApplyPromo()}
                            style={{
                              width: 78,
                              height: 38,
                              borderRadius: 8,
                              background: theme.surfaceElevated,
                              borderWidth: 1,
                              borderColor: theme.borderStrong,
                              alignItems: "center",
                              justifyContent: "center",
                              cursor: "pointer",
                            }}
                          >
                            <p style={{ fontSize: 12, color: theme.ink, textAlign: "center" }}>Apply</p>
                          </box>
                        </row>
                        {totals.appliedPromo ? (
                          <row style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                            <Badge label={`${totals.appliedPromo.code} APPLIED`} tone="success" />
                            <box
                              onClick={() => {
                                setPromoDraft("");
                                dispatchCart({ type: "SET_PROMO", code: null });
                              }}
                              style={{
                                width: 68,
                                height: 26,
                                borderRadius: 13,
                                background: theme.surfaceElevated,
                                borderWidth: 1,
                                borderColor: theme.borderStrong,
                                alignItems: "center",
                                justifyContent: "center",
                                cursor: "pointer",
                              }}
                            >
                              <p style={{ fontSize: 11, color: theme.ink, textAlign: "center" }}>Remove</p>
                            </box>
                          </row>
                        ) : null}
                      </column>

                      <Divider color={theme.divider} />

                      <column style={{ flexDirection: "column", gap: 8 }}>
                        <row style={{ flexDirection: "row", justifyContent: "space-between" }}>
                          <p style={{ fontSize: 13, color: theme.inkSecondary }}>Items:</p>
                          <p style={{ fontSize: 13, color: theme.ink }}>{formatMoney(totals.subtotal)}</p>
                        </row>
                        {totals.discount > 0 ? (
                          <row style={{ flexDirection: "row", justifyContent: "space-between" }}>
                            <p style={{ fontSize: 13, color: theme.success }}>Promo savings:</p>
                            <p style={{ fontSize: 13, color: theme.success }}>
                              {formatMoney(-totals.discount)}
                            </p>
                          </row>
                        ) : null}
                        <row style={{ flexDirection: "row", justifyContent: "space-between" }}>
                          <p style={{ fontSize: 13, color: theme.inkSecondary }}>Shipping:</p>
                          <p style={{ fontSize: 13, color: totals.shippingCost === 0 ? theme.success : theme.ink }}>
                            {totals.shippingCost === 0 ? "FREE" : formatMoney(totals.shippingCost)}
                          </p>
                        </row>
                        {totals.giftWrapCost > 0 ? (
                          <row style={{ flexDirection: "row", justifyContent: "space-between" }}>
                            <p style={{ fontSize: 13, color: theme.inkSecondary }}>Gift wrap:</p>
                            <p style={{ fontSize: 13, color: theme.ink }}>
                              {formatMoney(totals.giftWrapCost)}
                            </p>
                          </row>
                        ) : null}
                        <row style={{ flexDirection: "row", justifyContent: "space-between" }}>
                          <p style={{ fontSize: 13, color: theme.inkSecondary }}>Estimated tax:</p>
                          <p style={{ fontSize: 13, color: theme.ink }}>{formatMoney(totals.tax)}</p>
                        </row>
                      </column>

                      <Divider color={theme.divider} />

                      <row style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                        <p style={{ fontSize: 16, color: theme.dealRed }}>Order total:</p>
                        <p style={{ fontSize: 22, color: theme.dealRed }}>{formatMoney(totals.total)}</p>
                      </row>

                      <box
                        onClick={handlePlaceOrder}
                        style={{
                          height: 42,
                          borderRadius: 21,
                          background: theme.amazonYellow,
                          borderWidth: 1,
                          borderColor: theme.amazonYellowBorder,
                          alignItems: "center",
                          justifyContent: "center",
                          cursor: "pointer",
                        }}
                      >
                        <p style={{ fontSize: 14, color: theme.ink, textAlign: "center" }}>
                          Place your order • {formatMoney(totals.total)}
                        </p>
                      </box>
                      <p style={{ fontSize: 10, color: theme.inkSecondary }}>
                        Demo checkout — no real payment is processed.
                      </p>
                    </Card>
                  </row>
                )}
              </column>
            ) : null}

            {/* ================= CONFIRMATION VIEW ================= */}
            {view === "confirmation" ? (
              <column style={{ flexDirection: "column", alignItems: "center", paddingY: 36, gap: 18 }}>
                <Card
                  padding={36}
                  gap={14}
                  style={{ width: 540, background: theme.surface, borderColor: theme.border, borderRadius: 8, alignItems: "center" }}
                >
                  <box
                    style={{
                      width: 54,
                      height: 54,
                      borderRadius: 27,
                      background: theme.successSoft,
                      borderWidth: 2,
                      borderColor: theme.success,
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <p style={{ fontSize: 22, color: theme.success, textAlign: "center" }}>✓</p>
                  </box>
                  <p style={{ fontSize: 22, color: theme.success }}>Order placed, thank you!</p>
                  <p style={{ fontSize: 13, color: theme.inkSecondary }}>
                    Confirmation #{lastOrderId ?? ""} has been saved to your Orders history.
                  </p>
                  <row style={{ flexDirection: "row", gap: 12, marginTop: 8 }}>
                    <box
                      onClick={() => setView("orders")}
                      style={{
                        width: 150,
                        height: 38,
                        borderRadius: 19,
                        background: theme.amazonYellow,
                        borderWidth: 1,
                        borderColor: theme.amazonYellowBorder,
                        alignItems: "center",
                        justifyContent: "center",
                        cursor: "pointer",
                      }}
                    >
                      <p style={{ fontSize: 13, color: theme.ink, textAlign: "center" }}>View Orders</p>
                    </box>
                    <box
                      onClick={() => setView("shop")}
                      style={{
                        width: 164,
                        height: 38,
                        borderRadius: 19,
                        background: theme.surfaceElevated,
                        borderWidth: 1,
                        borderColor: theme.borderStrong,
                        alignItems: "center",
                        justifyContent: "center",
                        cursor: "pointer",
                      }}
                    >
                      <p style={{ fontSize: 13, color: theme.ink, textAlign: "center" }}>Continue Shopping</p>
                    </box>
                  </row>
                </Card>
              </column>
            ) : null}

            {/* ================= ORDERS VIEW ================= */}
            {view === "orders" ? (
              <column style={{ flexDirection: "column", gap: 14 }}>
                <column style={{ flexDirection: "column", gap: 2 }}>
                  <p style={{ fontSize: 22, color: theme.ink }}>Your Orders</p>
                  <p style={{ fontSize: 12, color: theme.inkSecondary }}>
                    {orders.length} order{orders.length === 1 ? "" : "s"} placed in this session
                  </p>
                </column>

                {orders.map((order) => (
                  <Card
                    key={order.id}
                    padding={18}
                    gap={10}
                    style={{ background: theme.surface, borderColor: theme.border, borderRadius: 8 }}
                  >
                    <row style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                      <row style={{ flexDirection: "row", gap: 10, alignItems: "center", flex: 1 }}>
                        <p style={{ fontSize: 15, color: theme.teal }}>{order.id}</p>
                        <Badge
                          label={order.status}
                          tone={order.status === "DELIVERED" ? "success" : order.status === "SHIPPED" ? "info" : "warning"}
                        />
                        {order.promoCode ? <Badge label={order.promoCode} tone="accent" /> : null}
                      </row>
                      <p style={{ fontSize: 12, color: theme.inkSecondary }}>Ordered {order.createdAt}</p>
                    </row>

                    <Divider color={theme.divider} />

                    <column style={{ flexDirection: "column", gap: 6 }}>
                      {order.items.map((item, idx) => (
                        <row key={`${order.id}-${idx}`} style={{ flexDirection: "row", justifyContent: "space-between" }}>
                          <row style={{ flexDirection: "row", gap: 8, alignItems: "center", flex: 1 }}>
                            <box style={{ width: 8, height: 8, borderRadius: 4, background: item.colorHex }} />
                            <p style={{ fontSize: 13, color: theme.ink }}>
                              {item.quantity}x {item.name} ({item.colorName})
                            </p>
                          </row>
                          <p style={{ fontSize: 13, color: theme.inkSecondary }}>
                            {formatMoney(item.unitPrice * item.quantity)}
                          </p>
                        </row>
                      ))}
                    </column>

                    <Divider color={theme.divider} />

                    <row style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                      <p style={{ fontSize: 12, color: theme.inkSecondary }}>
                        Ship to: {order.recipient} — {order.address}
                      </p>
                      <p style={{ fontSize: 15, color: theme.ink }}>
                        Total: {formatMoney(order.total)}
                      </p>
                    </row>
                  </Card>
                ))}
              </column>
            ) : null}

            {/* ================= FRAMEWORK QA LAB VIEW ================= */}
            {view === "qa" ? (
              <column style={{ flexDirection: "column", gap: 16 }}>
                <column style={{ flexDirection: "column", gap: 4 }}>
                  <p style={{ fontSize: 22, color: theme.ink }}>Hollow Framework QA Lab</p>
                  <p style={{ fontSize: 12, color: theme.inkSecondary }}>
                    Interactive native runtime checks verifying CSS cascade, hooks, controls, focus, clipboard, and nested scroll.
                  </p>
                </column>

                <row style={{ flexDirection: "row", gap: 16, alignItems: "flex-start" }}>
                  <Card padding={18} gap={12} style={{ flex: 1, background: theme.surface, borderColor: theme.border, borderRadius: 8 }}>
                    <p style={{ fontSize: 14, color: theme.ink }}>1. Native CSS Cascade and Box Model</p>
                    <row style={{ flexDirection: "row", gap: 12, alignItems: "center" }}>
                      <box className="qa-box-content">
                        <p style={{ fontSize: 11, color: "#007185" }}>content-box</p>
                      </box>
                      <box className="qa-box-border">
                        <p style={{ fontSize: 11, color: "#067d62" }}>border-box</p>
                      </box>
                    </row>
                    <box
                      className="qa-cascade-card"
                      data-qa="active"
                      style={{ padding: 10, borderWidth: 1, borderRadius: 6 }}
                    >
                      <p style={{ fontSize: 12, color: theme.ink }}>
                        Attribute selector [data-qa="active"] matched
                      </p>
                    </box>
                    <row style={{ flexDirection: "row", gap: 12, alignItems: "center" }}>
                      <box className="qa-hidden-box" style={{ padding: 8, borderRadius: 6 }}>
                        <p className="qa-visible-child" style={{ fontSize: 12 }}>
                          Visible child inside visibility:hidden
                        </p>
                      </box>
                      <box className="qa-none-box">
                        <p>Should not render</p>
                      </box>
                    </row>
                  </Card>

                  <Card padding={18} gap={12} style={{ flex: 1, background: theme.surface, borderColor: theme.border, borderRadius: 8 }}>
                    <p style={{ fontSize: 14, color: theme.ink }}>2. Built-in Controls and Effects</p>
                    <Switch checked={qaSwitch} onChange={setQaSwitch}>
                      Native Switch: {qaSwitch ? "ON" : "OFF"}
                    </Switch>
                    <Checkbox checked={qaCheckbox} onChange={setQaCheckbox}>
                      Native Checkbox: {qaCheckbox ? "Checked" : "Unchecked"}
                    </Checkbox>
                    <row style={{ flexDirection: "row", gap: 8 }}>
                      <box
                        onClick={() => {
                          void writeClipboardText("Hollow QA clipboard OK").then((ok) => {
                            showToast(ok ? "Copied test string to clipboard" : "Clipboard write unavailable", ok ? "success" : "warning");
                          });
                        }}
                        style={{
                          width: 110,
                          height: 34,
                          borderRadius: 17,
                          background: theme.amazonYellow,
                          borderWidth: 1,
                          borderColor: theme.amazonYellowBorder,
                          alignItems: "center",
                          justifyContent: "center",
                          cursor: "pointer",
                        }}
                      >
                        <p style={{ fontSize: 12, color: theme.ink, textAlign: "center" }}>Copy Test</p>
                      </box>
                      <box
                        onClick={() => {
                          void readClipboardText().then((text) => {
                            setQaClipboard(text === null ? "(empty/error)" : text.slice(0, 42));
                          });
                        }}
                        style={{
                          width: 110,
                          height: 34,
                          borderRadius: 17,
                          background: theme.surfaceElevated,
                          borderWidth: 1,
                          borderColor: theme.borderStrong,
                          alignItems: "center",
                          justifyContent: "center",
                          cursor: "pointer",
                        }}
                      >
                        <p style={{ fontSize: 12, color: theme.ink, textAlign: "center" }}>Paste Read</p>
                      </box>
                    </row>
                    <p style={{ fontSize: 11, color: theme.inkSecondary }}>
                      Clipboard: {qaClipboard} | Mount count ref: {String(mountCount.current)}
                    </p>
                  </Card>
                </row>

                <row style={{ flexDirection: "row", gap: 16, alignItems: "flex-start" }}>
                  <Card padding={18} gap={10} style={{ flex: 1, background: theme.surface, borderColor: theme.border, borderRadius: 8 }}>
                    <row style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                      <p style={{ fontSize: 14, color: theme.ink }}>3. Nested Scroll and Keyed List</p>
                      <box
                        onClick={() =>
                          setQaItems((prev) => [...prev, `Token #${prev.length + 1}`])
                        }
                        style={{
                          width: 92,
                          height: 28,
                          borderRadius: 14,
                          background: theme.amazonYellow,
                          borderWidth: 1,
                          borderColor: theme.amazonYellowBorder,
                          alignItems: "center",
                          justifyContent: "center",
                          cursor: "pointer",
                        }}
                      >
                        <p style={{ fontSize: 11, color: theme.ink, textAlign: "center" }}>+ Add Item</p>
                      </box>
                    </row>
                    <column
                      id="qa-nested-scroll"
                      style={{
                        flexDirection: "column",
                        height: 140,
                        overflow: "auto",
                        padding: 8,
                        gap: 6,
                        borderRadius: 6,
                        background: theme.surfaceElevated,
                        borderWidth: 1,
                        borderColor: theme.border,
                      }}
                    >
                      {qaItems.map((label) => (
                        <row
                          key={label}
                          style={{
                            flexDirection: "row",
                            justifyContent: "space-between",
                            alignItems: "center",
                            padding: 8,
                            borderRadius: 4,
                            background: theme.surface,
                            borderWidth: 1,
                            borderColor: theme.border,
                          }}
                        >
                          <p style={{ fontSize: 12, color: theme.ink }}>{label}</p>
                          <box
                            onClick={() => setQaItems((prev) => prev.filter((item) => item !== label))}
                            style={{ cursor: "pointer" }}
                          >
                            <p style={{ fontSize: 11, color: theme.teal }}>Remove</p>
                          </box>
                        </row>
                      ))}
                    </column>
                  </Card>

                  <Card padding={18} gap={10} style={{ flex: 1, background: theme.surface, borderColor: theme.border, borderRadius: 8 }}>
                    <p style={{ fontSize: 14, color: theme.ink }}>4. Keyboard and Focus Probe</p>
                    <box
                      id="qa-key-probe"
                      focusable
                      tabIndex={0}
                      onKeyDown={(event: any) =>
                        setQaLastKey(
                          `${event.key} (ctrl:${!!event.ctrlKey} shift:${!!event.shiftKey} code:${event.keyCode})`
                        )
                      }
                      style={{
                        padding: 12,
                        borderRadius: 6,
                        background: theme.infoSoft,
                        borderWidth: 1,
                        borderColor: theme.teal,
                        cursor: "pointer",
                      }}
                    >
                      <p style={{ fontSize: 12, color: theme.ink }}>
                        Click or Tab here and press any key
                      </p>
                    </box>
                    <p style={{ fontSize: 12, color: theme.teal }}>Last key: {qaLastKey}</p>
                  </Card>
                </row>
              </column>
            ) : null}
          </column>
        </row>

        {/* TOAST NOTIFICATION BAR */}
        {toast ? (
          <row
            style={{
              flexDirection: "row",
              height: 38,
              paddingX: 18,
              background:
                toast.tone === "success"
                  ? theme.successSoft
                  : toast.tone === "warning"
                    ? theme.warningSoft
                    : theme.infoSoft,
              borderWidth: 1,
              borderColor:
                toast.tone === "success"
                  ? theme.success
                  : toast.tone === "warning"
                    ? theme.warning
                    : theme.teal,
              borderRadius: 1,
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <p
              style={{
                fontSize: 12,
                color:
                  toast.tone === "success"
                    ? theme.success
                    : toast.tone === "warning"
                      ? theme.warning
                      : theme.teal,
              }}
            >
              {toast.text}
            </p>
            <box onClick={() => setToast(null)} style={{ cursor: "pointer" }}>
              <p style={{ fontSize: 12, color: theme.inkSecondary }}>Dismiss ×</p>
            </box>
          </row>
        ) : null}
      </column>
    </StoreThemeContext.Provider>
  );
}
