export type Category =
  | "All"
  | "Audio"
  | "Keyboards"
  | "Lighting"
  | "Deskware"
  | "Carry"
  | "Wearables";

export type ArtKind =
  | "keyboard"
  | "headphones"
  | "lamp"
  | "speaker"
  | "backpack"
  | "watch"
  | "mug"
  | "stand"
  | "earbuds"
  | "camera"
  | "sleeve"
  | "hoodie";

export interface Colorway {
  id: string;
  name: string;
  hex: string;
  accent: string;
}

export interface ProductReview {
  id: string;
  author: string;
  rating: number;
  date: string;
  title: string;
  body: string;
}

export interface Product {
  id: string;
  sku: string;
  brand: string;
  name: string;
  subtitle: string;
  description: string;
  category: Exclude<Category, "All">;
  price: number;
  compareAtPrice?: number;
  rating: number;
  reviewCount: number;
  stock: number;
  badge?: "NEW" | "BESTSELLER" | "LIMITED" | "SALE" | "LOW STOCK";
  featured?: boolean;
  art: ArtKind;
  backdropFrom: string;
  backdropTo: string;
  colorways: Colorway[];
  specs: Array<{ label: string; value: string }>;
  reviews: ProductReview[];
}

export interface CartItem {
  key: string; // `${productId}:${colorwayId}`
  productId: string;
  colorwayId: string;
  quantity: number;
}

export type ShippingMethod = "standard" | "express" | "overnight";

export interface PromoRule {
  code: string;
  label: string;
  type: "percent" | "freeship";
  value: number;
  minSubtotal: number;
}

export interface OrderRecord {
  id: string;
  createdAt: string;
  status: "PROCESSING" | "SHIPPED" | "DELIVERED";
  items: Array<{
    productId: string;
    name: string;
    colorName: string;
    colorHex: string;
    unitPrice: number;
    quantity: number;
  }>;
  shippingMethod: ShippingMethod;
  recipient: string;
  address: string;
  note: string;
  giftWrap: boolean;
  promoCode: string | null;
  subtotal: number;
  discount: number;
  shippingCost: number;
  tax: number;
  total: number;
}

export const CATEGORIES: Category[] = [
  "All",
  "Audio",
  "Keyboards",
  "Lighting",
  "Deskware",
  "Carry",
  "Wearables",
];

export const SHIPPING_OPTIONS: Array<{
  id: ShippingMethod;
  label: string;
  eta: string;
  cost: number;
}> = [
  { id: "standard", label: "Standard Ground", eta: "5-7 business days", cost: 0 },
  { id: "express", label: "Express Air", eta: "2-3 business days", cost: 18 },
  { id: "overnight", label: "Next-Day Priority", eta: "Tomorrow by 10 AM", cost: 32 },
];

export const PROMO_CODES: PromoRule[] = [
  {
    code: "HOLLOW20",
    label: "20% off your order",
    type: "percent",
    value: 0.2,
    minSubtotal: 0,
  },
  {
    code: "WELCOME10",
    label: "10% off orders over $100",
    type: "percent",
    value: 0.1,
    minSubtotal: 100,
  },
  {
    code: "FREESHIP",
    label: "Free Express or Overnight shipping",
    type: "freeship",
    value: 0,
    minSubtotal: 0,
  },
];

export const TAX_RATE = 0.085;
export const GIFT_WRAP_FEE = 12;

export const PRODUCTS: Product[] = [
  {
    id: "kova-75",
    sku: "ATL-KB-075",
    brand: "KOVA LABS",
    name: "Kova-75 Mechanical Keyboard",
    subtitle: "CNC anodized aluminum • Gasket mount • Tri-mode wireless",
    description:
      "Machined from a single billet of 6063 aluminum with a tuned brass weight and hot-swappable tactile switches. Built for effortless daily typing with 140-hour battery life.",
    category: "Keyboards",
    price: 289,
    compareAtPrice: 329,
    rating: 4.9,
    reviewCount: 318,
    stock: 14,
    badge: "NEW",
    featured: true,
    art: "keyboard",
    backdropFrom: "#1f2739",
    backdropTo: "#141925",
    colorways: [
      { id: "obsidian", name: "Obsidian", hex: "#2c3342", accent: "#ff6b4a" },
      { id: "silver", name: "Raw Silver", hex: "#c7ced9", accent: "#3b82f6" },
      { id: "sage", name: "Field Sage", hex: "#5a6e63", accent: "#f59e0b" },
    ],
    specs: [
      { label: "Layout", value: "75% Compact (82 Keys)" },
      { label: "Chassis", value: "6063 CNC Aluminum + Brass Weight" },
      { label: "Switches", value: "Hot-Swap 5-Pin Tactile" },
      { label: "Connectivity", value: "USB-C, 2.4GHz, Bluetooth 5.3" },
      { label: "Battery", value: "4000 mAh (up to 140 hrs)" },
    ],
    reviews: [
      {
        id: "r1",
        author: "Maya R.",
        rating: 5,
        date: "Dec 18, 2026",
        title: "Best acoustics straight out of the box",
        body: "Zero ping, creamy bottom-out, and the coral escape key ties my whole desk together.",
      },
      {
        id: "r2",
        author: "Daniel K.",
        rating: 5,
        date: "Dec 10, 2026",
        title: "Solid tank of a keyboard",
        body: "Tri-mode switching between desktop and laptop is instantaneous. Worth every dollar.",
      },
    ],
  },
  {
    id: "solis-h1",
    sku: "ATL-AU-101",
    brand: "SOLIS AUDIO",
    name: "Solis H1 Reference Headphones",
    subtitle: "Planar magnetic drivers • Lambskin pads • USB-C lossless",
    description:
      "Open-studio clarity tuned into a closed-back silhouette. Custom 50mm planar drivers deliver fast transients, deep sub-bass extension, and all-day clamp comfort.",
    category: "Audio",
    price: 349,
    rating: 4.8,
    reviewCount: 204,
    stock: 9,
    badge: "BESTSELLER",
    art: "headphones",
    backdropFrom: "#242133",
    backdropTo: "#151621",
    colorways: [
      { id: "graphite", name: "Graphite", hex: "#353b4a", accent: "#ff6b4a" },
      { id: "chalk", name: "Chalk", hex: "#d6dae2", accent: "#10b981" },
      { id: "midnight", name: "Midnight Blue", hex: "#283959", accent: "#60a5fa" },
    ],
    specs: [
      { label: "Driver", value: "50mm Planar Magnetic" },
      { label: "Response", value: "10 Hz - 42 kHz" },
      { label: "Battery", value: "48 hrs ANC On" },
      { label: "Weight", value: "278 g" },
    ],
    reviews: [
      {
        id: "r3",
        author: "Priya S.",
        rating: 5,
        date: "Dec 14, 2026",
        title: "Replaced my studio monitors for late sessions",
        body: "Incredible imaging and the ear cushions barely warm up after four hours.",
      },
    ],
  },
  {
    id: "halo-desk-lamp",
    sku: "ATL-LT-204",
    brand: "NORDO STUDIO",
    name: "Arc-02 Cantilever Desk Lamp",
    subtitle: "CRI 97+ LED array • Stepless warmth dial • Weighted base",
    description:
      "Precision counterbalanced arm machined with hidden tension pivots. Smoothly sweeps from crisp 5600K daylight focus to warm 2700K evening ambience.",
    category: "Lighting",
    price: 168,
    rating: 4.7,
    reviewCount: 142,
    stock: 3,
    badge: "LOW STOCK",
    art: "lamp",
    backdropFrom: "#26231e",
    backdropTo: "#16161d",
    colorways: [
      { id: "matte-black", name: "Matte Black", hex: "#2c313b", accent: "#f59e0b" },
      { id: "bone", name: "Warm Bone", hex: "#dad3c5", accent: "#ff6b4a" },
    ],
    specs: [
      { label: "Color Accuracy", value: "CRI 97+" },
      { label: "Temperature", value: "2700K - 5600K Stepless" },
      { label: "Brightness", value: "950 Lumens" },
      { label: "Reach", value: "540 mm Articulated Arm" },
    ],
    reviews: [
      {
        id: "r4",
        author: "Liam T.",
        rating: 5,
        date: "Dec 04, 2026",
        title: "Zero screen glare",
        body: "The asymmetric bar casts light strictly on the desk surface and never hits my monitor.",
      },
    ],
  },
  {
    id: "mono-speaker",
    sku: "ATL-AU-220",
    brand: "SOLIS AUDIO",
    name: "Monolith One Wireless Speaker",
    subtitle: "360-degree acoustic array • Cast aluminum grille",
    description:
      "Architectural wireless speaker wrapped in perforated anodized aluminum with a custom tactile volume ring and AirPlay 2 / Bluetooth multi-room pairing.",
    category: "Audio",
    price: 229,
    compareAtPrice: 269,
    rating: 4.6,
    reviewCount: 96,
    stock: 22,
    badge: "SALE",
    art: "speaker",
    backdropFrom: "#192629",
    backdropTo: "#121720",
    colorways: [
      { id: "slate", name: "Slate", hex: "#384454", accent: "#10b981" },
      { id: "terracotta", name: "Terracotta", hex: "#b55d45", accent: "#f59e0b" },
      { id: "ash", name: "Ash Grey", hex: "#9aa3b2", accent: "#ff6b4a" },
    ],
    specs: [
      { label: "Output", value: "60W Class-D Tri-Amp" },
      { label: "Array", value: "Dual Tweeters + 4\" Sub" },
      { label: "Battery", value: "18 hrs Playback" },
      { label: "Ingress", value: "IPX4 Splash Resistant" },
    ],
    reviews: [
      {
        id: "r5",
        author: "Noah W.",
        rating: 4,
        date: "Nov 29, 2026",
        title: "Fills the studio easily",
        body: "Crisp midrange and looks like a sculpture sitting on the credenza.",
      },
    ],
  },
  {
    id: "transit-pack",
    sku: "ATL-CR-310",
    brand: "WARDEN CARRY",
    name: "Transit 24L Modular Pack",
    subtitle: "Cordura ballistic nylon • Suspended 16\" laptop vault",
    description:
      "Weather-sealed everyday carry pack engineered with quick-access magnetic pockets, clamshell packing geometry, and breathable molded back channeling.",
    category: "Carry",
    price: 195,
    rating: 4.9,
    reviewCount: 412,
    stock: 19,
    badge: "BESTSELLER",
    art: "backpack",
    backdropFrom: "#1b242c",
    backdropTo: "#121620",
    colorways: [
      { id: "charcoal", name: "Charcoal", hex: "#2f3644", accent: "#ff6b4a" },
      { id: "olive", name: "Olive Drab", hex: "#545d4a", accent: "#f59e0b" },
      { id: "navy", name: "Deep Navy", hex: "#243554", accent: "#3b82f6" },
    ],
    specs: [
      { label: "Volume", value: "24 Liters" },
      { label: "Shell", value: "1680D Recycled Ballistic Nylon" },
      { label: "Laptop Sleeve", value: "Up to 16.2\" Suspended" },
      { label: "Weight", value: "1.18 kg" },
    ],
    reviews: [
      {
        id: "r6",
        author: "Elena M.",
        rating: 5,
        date: "Dec 19, 2026",
        title: "Carried it across three flights",
        body: "Stands upright on its own and swallows a laptop, camera cube, and headphones cleanly.",
      },
    ],
  },
  {
    id: "chrono-field",
    sku: "ATL-WR-009",
    brand: "VEX HOROLOGY",
    name: "Field-01 Titanium Watch",
    subtitle: "Grade 5 titanium • Sapphire crystal • Japanese automatic",
    description:
      "Featherweight daily timepiece featuring high-contrast luminous markers, screw-down crown, and an exhibition caseback revealing its tuned mechanical movement.",
    category: "Wearables",
    price: 390,
    rating: 4.8,
    reviewCount: 89,
    stock: 6,
    badge: "LIMITED",
    art: "watch",
    backdropFrom: "#20242f",
    backdropTo: "#12151f",
    colorways: [
      { id: "stealth", name: "Stealth Ti", hex: "#444b59", accent: "#ff6b4a" },
      { id: "sand", name: "Sand Dial", hex: "#d1c7b2", accent: "#3b82f6" },
    ],
    specs: [
      { label: "Case", value: "39 mm Grade 5 Titanium" },
      { label: "Movement", value: "24-Jewel Automatic (42h Reserve)" },
      { label: "Crystal", value: "Domed Sapphire, AR Coated" },
      { label: "Water Rating", value: "100M / 10 ATM" },
    ],
    reviews: [
      {
        id: "r7",
        author: "Chris B.",
        rating: 5,
        date: "Dec 01, 2026",
        title: "Disappears on the wrist",
        body: "Titanium weight plus crisp dial legibility makes it my everyday pick.",
      },
    ],
  },
  {
    id: "kiln-mug",
    sku: "ATL-DW-112",
    brand: "KILN OBJECTS",
    name: "Thermal Ceramic Pour Mug",
    subtitle: "Double-wall stoneware • Matte glaze • Cork base",
    description:
      "Wheel-inspired slip-cast mug combining a tactile unglazed outer foot with a heat-retaining satin interior glazed for clean coffee aromatics.",
    category: "Deskware",
    price: 38,
    rating: 4.7,
    reviewCount: 256,
    stock: 48,
    art: "mug",
    backdropFrom: "#282223",
    backdropTo: "#171821",
    colorways: [
      { id: "espresso", name: "Espresso", hex: "#4a3b36", accent: "#ff6b4a" },
      { id: "chalk", name: "Chalk", hex: "#d8d6cf", accent: "#10b981" },
      { id: "cobalt", name: "Kiln Cobalt", hex: "#35538a", accent: "#f59e0b" },
    ],
    specs: [
      { label: "Capacity", value: "320 ml / 10.8 oz" },
      { label: "Material", value: "High-Fire Stoneware" },
      { label: "Care", value: "Dishwasher Safe" },
    ],
    reviews: [
      {
        id: "r8",
        author: "Sora H.",
        rating: 5,
        date: "Dec 15, 2026",
        title: "Perfect hand weight",
        body: "Keeps espresso warm through long coding blocks without burning your fingers.",
      },
    ],
  },
  {
    id: "atlas-stand",
    sku: "ATL-DW-408",
    brand: "NORDO STUDIO",
    name: "Atlas Solid Monitor Riser",
    subtitle: "American walnut deck • Brushed steel legs • Cable tray",
    description:
      "Elevates ultrawide or dual monitors to ergonomic eye height while freeing generous under-desk storage for keyboards, audio interfaces, and notebooks.",
    category: "Deskware",
    price: 145,
    rating: 4.8,
    reviewCount: 163,
    stock: 0,
    art: "stand",
    backdropFrom: "#24201c",
    backdropTo: "#141822",
    colorways: [
      { id: "walnut", name: "Oiled Walnut", hex: "#6b4f3a", accent: "#f59e0b" },
      { id: "oak", name: "Smoked Oak", hex: "#8e7356", accent: "#3b82f6" },
    ],
    specs: [
      { label: "Width", value: "1060 mm (41.7 in)" },
      { label: "Load Capacity", value: "45 kg / 100 lbs" },
      { label: "Clearance", value: "88 mm Underneath" },
    ],
    reviews: [
      {
        id: "r9",
        author: "Jordan P.",
        rating: 5,
        date: "Nov 22, 2026",
        title: "Zero wobble under a 38-inch ultrawide",
        body: "The matte finish matches natural daylight wonderfully.",
      },
    ],
  },
  {
    id: "pulse-buds",
    sku: "ATL-AU-305",
    brand: "SOLIS AUDIO",
    name: "Pulse ANC Pocket Earbuds",
    subtitle: "Adaptive noise cancel • Qi2 magnetic case • IP55",
    description:
      "Low-profile acoustic earbuds housed in a pebble-smooth anodized charging case with instant multipoint pairing and transparent studio ambient mode.",
    category: "Audio",
    price: 159,
    compareAtPrice: 189,
    rating: 4.5,
    reviewCount: 184,
    stock: 27,
    badge: "SALE",
    art: "earbuds",
    backdropFrom: "#192231",
    backdropTo: "#12161f",
    colorways: [
      { id: "onyx", name: "Onyx", hex: "#2d3340", accent: "#3b82f6" },
      { id: "coral", name: "Coral Signal", hex: "#d95b43", accent: "#f59e0b" },
    ],
    specs: [
      { label: "Drivers", value: "11mm Dynamic Titanium" },
      { label: "Total Battery", value: "36 hrs with Case" },
      { label: "Charging", value: "USB-C + Qi2 Wireless" },
    ],
    reviews: [
      {
        id: "r10",
        author: "Tariq N.",
        rating: 4,
        date: "Dec 12, 2026",
        title: "Great commuter ANC",
        body: "Case snaps shut with a super satisfying magnetic click.",
      },
    ],
  },
  {
    id: "frame-cam",
    sku: "ATL-WR-440",
    brand: "KINO OPTICS",
    name: "Range-X Compact Camera",
    subtitle: "APS-C sensor • Fixed 28mm f/2 • Machined dials",
    description:
      "A distraction-free street photography tool built around dedicated shutter, aperture, and exposure compensation dials in a jacket-pocket body.",
    category: "Wearables",
    price: 649,
    rating: 4.9,
    reviewCount: 64,
    stock: 4,
    badge: "NEW",
    art: "camera",
    backdropFrom: "#1e222e",
    backdropTo: "#11151d",
    colorways: [
      { id: "silver-top", name: "Silver Top", hex: "#b8c0cc", accent: "#ff6b4a" },
      { id: "all-black", name: "All Black", hex: "#2a2f3a", accent: "#f59e0b" },
    ],
    specs: [
      { label: "Sensor", value: "26MP Back-Illuminated APS-C" },
      { label: "Lens", value: "28mm f/2 Aspherical" },
      { label: "Weight", value: "312 g Body Only" },
    ],
    reviews: [
      {
        id: "r11",
        author: "Hannah L.",
        rating: 5,
        date: "Dec 20, 2026",
        title: "Brought the joy back to shooting",
        body: "Physical dials make every frame intentional.",
      },
    ],
  },
  {
    id: "folio-sleeve",
    sku: "ATL-CR-190",
    brand: "WARDEN CARRY",
    name: "Magnetic Leather Tech Folio",
    subtitle: "Full-grain vegetable tanned • Felt-lined • 14\" & 16\"",
    description:
      "Slim protective sleeve that opens flat into a travel desk mat, with discreet magnetic cable loops and zero zippers to scratch anodized edges.",
    category: "Carry",
    price: 89,
    rating: 4.6,
    reviewCount: 127,
    stock: 31,
    art: "sleeve",
    backdropFrom: "#28201d",
    backdropTo: "#141720",
    colorways: [
      { id: "saddle", name: "Saddle Brown", hex: "#8a5a3a", accent: "#f59e0b" },
      { id: "noir", name: "Noir", hex: "#2c303a", accent: "#ff6b4a" },
    ],
    specs: [
      { label: "Material", value: "Full-Grain Veg-Tan Leather" },
      { label: "Interior", value: "Merino Wool Felt" },
      { label: "Closure", value: "Concealed Neodymium Magnets" },
    ],
    reviews: [
      {
        id: "r12",
        author: "Gavin D.",
        rating: 5,
        date: "Dec 02, 2026",
        title: "Ages beautifully",
        body: "Already picking up a warm patina after three weeks of commuting.",
      },
    ],
  },
  {
    id: "studio-hoodie",
    sku: "ATL-WR-520",
    brand: "ATELIER STUDIO",
    name: "Heavyweight Loopback Hoodie",
    subtitle: "480 GSM organic cotton • Boxy architectural drape",
    description:
      "Garment-dyed fleece engineered to hold its crisp collar and shoulder structure wash after wash. Double-lined hood with zero dangling drawstrings.",
    category: "Wearables",
    price: 118,
    rating: 4.8,
    reviewCount: 215,
    stock: 16,
    badge: "BESTSELLER",
    art: "hoodie",
    backdropFrom: "#1f222d",
    backdropTo: "#131722",
    colorways: [
      { id: "carbon", name: "Carbon Wash", hex: "#373c47", accent: "#ff6b4a" },
      { id: "forest", name: "Pine", hex: "#2f473e", accent: "#10b981" },
      { id: "stone", name: "Stone", hex: "#a8a49c", accent: "#3b82f6" },
    ],
    specs: [
      { label: "Fabric", value: "480 GSM 100% Organic Cotton" },
      { label: "Fit", value: "Relaxed Boxy Silhouette" },
      { label: "Origin", value: "Cut & Sewn in Portugal" },
    ],
    reviews: [
      {
        id: "r13",
        author: "Olivia C.",
        rating: 5,
        date: "Dec 17, 2026",
        title: "Instant favorite layer",
        body: "Dense, warm, and super clean without loud logos.",
      },
    ],
  },
];

export const INITIAL_ORDERS: OrderRecord[] = [
  {
    id: "ATL-84920",
    createdAt: "Dec 12, 2026",
    status: "SHIPPED",
    items: [
      {
        productId: "kiln-mug",
        name: "Thermal Ceramic Pour Mug",
        colorName: "Kiln Cobalt",
        colorHex: "#35538a",
        unitPrice: 38,
        quantity: 2,
      },
      {
        productId: "halo-desk-lamp",
        name: "Arc-02 Cantilever Desk Lamp",
        colorName: "Matte Black",
        colorHex: "#2c313b",
        unitPrice: 168,
        quantity: 1,
      },
    ],
    shippingMethod: "express",
    recipient: "Jordan Rivera",
    address: "742 Evergreen Way, Seattle, WA 98101",
    note: "Leave at studio reception desk.",
    giftWrap: false,
    promoCode: "FREESHIP",
    subtotal: 244,
    discount: 0,
    shippingCost: 0,
    tax: 20.74,
    total: 264.74,
  },
];

export function formatMoney(amount: number): string {
  const fixed = Math.abs(amount).toFixed(2);
  const parts = fixed.split(".");
  parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const formatted = parts[1] === "00" ? parts[0] : `${parts[0]}.${parts[1]}`;
  return `${amount < 0 ? "-" : ""}$${formatted}`;
}

export function getProductById(id: string): Product | undefined {
  return PRODUCTS.find((product) => product.id === id);
}

export function getColorway(product: Product, colorwayId?: string): Colorway {
  return product.colorways.find((c) => c.id === colorwayId) ?? product.colorways[0];
}

export interface CartTotals {
  itemCount: number;
  subtotal: number;
  discount: number;
  shippingCost: number;
  giftWrapCost: number;
  tax: number;
  total: number;
  appliedPromo: PromoRule | null;
}

export function computeCartTotals(
  items: CartItem[],
  shippingMethod: ShippingMethod,
  promoCode: string | null,
  giftWrap: boolean
): CartTotals {
  let itemCount = 0;
  let subtotal = 0;
  for (const item of items) {
    const product = getProductById(item.productId);
    if (!product) continue;
    itemCount += item.quantity;
    subtotal += product.price * item.quantity;
  }

  const rule = promoCode
    ? PROMO_CODES.find((p) => p.code.toUpperCase() === promoCode.toUpperCase()) ?? null
    : null;
  const eligibleRule = rule && subtotal >= rule.minSubtotal ? rule : null;

  const discount =
    eligibleRule?.type === "percent" ? roundCurrency(subtotal * eligibleRule.value) : 0;

  const shippingOption =
    SHIPPING_OPTIONS.find((opt) => opt.id === shippingMethod) ?? SHIPPING_OPTIONS[0];
  const rawShipping = itemCount > 0 ? shippingOption.cost : 0;
  const shippingCost = eligibleRule?.type === "freeship" ? 0 : rawShipping;
  const giftWrapCost = itemCount > 0 && giftWrap ? GIFT_WRAP_FEE : 0;
  const taxableBase = Math.max(0, subtotal - discount + giftWrapCost);
  const tax = roundCurrency(taxableBase * TAX_RATE);
  const total = roundCurrency(taxableBase + shippingCost + tax);

  return {
    itemCount,
    subtotal: roundCurrency(subtotal),
    discount,
    shippingCost,
    giftWrapCost,
    tax,
    total,
    appliedPromo: eligibleRule,
  };
}

function roundCurrency(value: number): number {
  return Math.round(value * 100) / 100;
}

export function filterAndSortProducts(
  products: Product[],
  options: {
    category: Category;
    query: string;
    inStockOnly: boolean;
    priceRange: "all" | "under150" | "150to350" | "over350";
    sort: "featured" | "price-asc" | "price-desc" | "rating";
  }
): Product[] {
  const q = options.query.trim().toLowerCase();
  const filtered = products.filter((product) => {
    if (options.category !== "All" && product.category !== options.category) return false;
    if (options.inStockOnly && product.stock <= 0) return false;
    if (options.priceRange === "under150" && product.price >= 150) return false;
    if (options.priceRange === "150to350" && (product.price < 150 || product.price > 350))
      return false;
    if (options.priceRange === "over350" && product.price <= 350) return false;
    if (q) {
      const haystack = `${product.brand} ${product.name} ${product.subtitle} ${product.category} ${product.sku}`.toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });

  const sorted = [...filtered];
  if (options.sort === "price-asc") sorted.sort((a, b) => a.price - b.price);
  else if (options.sort === "price-desc") sorted.sort((a, b) => b.price - a.price);
  else if (options.sort === "rating")
    sorted.sort((a, b) => b.rating - a.rating || b.reviewCount - a.reviewCount);
  else sorted.sort((a, b) => Number(!!b.featured) - Number(!!a.featured));
  return sorted;
}

export type CartState = {
  items: CartItem[];
  shippingMethod: ShippingMethod;
  promoCode: string | null;
  giftWrap: boolean;
};

export type CartAction =
  | { type: "ADD"; productId: string; colorwayId: string; quantity?: number }
  | { type: "REMOVE"; key: string }
  | { type: "SET_QTY"; key: string; quantity: number }
  | { type: "SET_SHIPPING"; method: ShippingMethod }
  | { type: "SET_PROMO"; code: string | null }
  | { type: "SET_GIFT_WRAP"; enabled: boolean }
  | { type: "CLEAR" };

export function cartReducer(state: CartState, action: CartAction): CartState {
  switch (action.type) {
    case "ADD": {
      const key = `${action.productId}:${action.colorwayId}`;
      const qty = Math.max(1, action.quantity ?? 1);
      const existing = state.items.find((item) => item.key === key);
      if (existing) {
        return {
          ...state,
          items: state.items.map((item) =>
            item.key === key ? { ...item, quantity: Math.min(20, item.quantity + qty) } : item
          ),
        };
      }
      return {
        ...state,
        items: [...state.items, { key, productId: action.productId, colorwayId: action.colorwayId, quantity: qty }],
      };
    }
    case "REMOVE":
      return { ...state, items: state.items.filter((item) => item.key !== action.key) };
    case "SET_QTY": {
      if (action.quantity <= 0) {
        return { ...state, items: state.items.filter((item) => item.key !== action.key) };
      }
      return {
        ...state,
        items: state.items.map((item) =>
          item.key === action.key ? { ...item, quantity: Math.min(20, action.quantity) } : item
        ),
      };
    }
    case "SET_SHIPPING":
      return { ...state, shippingMethod: action.method };
    case "SET_PROMO":
      return { ...state, promoCode: action.code };
    case "SET_GIFT_WRAP":
      return { ...state, giftWrap: action.enabled };
    case "CLEAR":
      return { ...state, items: [], promoCode: null, giftWrap: false };
    default:
      return state;
  }
}

export function chunkRows<T>(items: T[], size: number): T[][] {
  const rows: T[][] = [];
  for (let i = 0; i < items.length; i += size) rows.push(items.slice(i, i + size));
  return rows;
}
