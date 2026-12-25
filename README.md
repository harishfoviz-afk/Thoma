# T H O M A &nbsp; B L O O M S — Budget & Product Costing PWA

An offline-first, mobile-friendly **Progressive Web App (PWA)** built in INR (`₹`, `en-IN`) for **Thoma BLOOMS** (flowers & gifting solutions) to manage **CapEx/OpEx budget pools**, track unit-aware material pricing, and run **BOM → COGS → Selling Price** product costing with zero backend servers or external CDN dependencies.

---

## Brand Identity & Color System

Tailored to **T H O M A BLOOMS**'s botanical flowers and gifting studio:

| Role | Color Name | Hex |
| :--- | :--- | :--- |
| Primary Brand / OpEx | Botanical Sage | `#2F4F3E` |
| Floral Accent / CapEx | Terracotta Peony | `#C46D5E` |
| Warning (70%) / Ribbon Brass | Marigold Brass | `#C8933B` |
| Critical Alert (90%+) / Destructive | Velvet Crimson | `#A83B40` |
| Background Canvas | Warm Ivory | `#FAF6F1` |
| Soft Table / Chip Surface | Pressed Linen | `#F2EAE0` |

---

## Features & Tabs

1. **Dashboard & Pools**
   - Default presets: **₹10,000 Starter Pool** and **₹20,000 Seasonal Gifting Pool**, plus custom date-bounded pools.
   - Displays **Remaining Balance**, **Remaining Runway (days)**, **Daily Burn Rate**, **CapEx vs. OpEx split** (inline SVG donut chart), **Category Breakdown** bars, and automatic **70% warning / 90% critical** threshold alerts.
   - Filterable **Transaction Ledger** with search, pool/type/category filters, edit/delete actions, asset tags, depreciation notes, and receipt/vendor notes.

2. **Expenses & Item Price Catalog**
   - Toggle cleanly between **OpEx (Consumables)** and **CapEx (Equipment, Tools, Asset Tag, Useful Life / Depreciation Note)**.
   - Unit-aware OpEx fields: Item Name (with smart autocomplete), Quantity, Per-Piece / Unit Size, Unit (`pcs`, `pack`, `roll`, `g`, `m`, `sheet`, `bundle`, `box`, `ml`), Total Amount (`₹`), Payment Mode (`UPI`, `Cash`, `Card`, `Bank Transfer`), Vendor, Date, and Pool.
   - Live auto-calculated **Effective Units**, **Cost per Pack**, and **Cost per Effective Unit (₹/unit)**.
   - **Item Price Catalog / Master Rate Table** automatically derived from OpEx purchases showing **Latest Rate**, **Weighted Average Rate**, **Manual Override**, purchase trends, and one-click rate-source selection.

3. **Product Costing (BOM → COGS → Selling Price)**
   - Build composite floral & gifting SKUs from scratch or duplicate saved recipes.
   - Carry forward items directly from the OpEx Item Price Catalog or add ad-hoc lines, with per-product and global **Sync Latest OpEx** actions.
   - Roll-up includes **Direct Materials (COGS)**, optional **Packaging / Labor / Overhead**, and **Total Cost of Goods**.
   - Pricing calculator toggles **Gross Margin %** (on selling price) vs. **Markup on Cost %** and displays **both** effective percentages side by side so there is zero ambiguity.
   - Supports **Delivery Fee (₹)** (either absorbed in selling price or charged separately), **Platform / Payment Fee %**, **Final Selling Price (₹)**, and **Net Profit (₹)**.
   - Save, duplicate, delete recipes, and **Record Batch Production** (logs a pool deduction without distorting raw material unit rates).

4. **Orders**
   - Log customer orders with an auto-generated unique **Order ID** (`TB-ORD-0001`, editable with uniqueness check), **Customer Name**, **Customer Number** (tap-to-call `tel:` link), **Customer Location / Delivery Address**, **Status** (`Open`, `In Progress`, `Closed`), and optional **Efforts Cost (`₹`)** & **Shipping Cost (`₹`)**.
   - Includes optional Item/Bouquet autofill from Product Costing recipes (auto-fills selling price), Order Value (`₹`), Order/Delivery Date, inline one-tap status changes, status KPI filters, and CSV export.

5. **P&L (Profit & Loss)**
   - Combines **Sales** (default: Closed orders only, with toggles for Closed + In Progress or All Orders) against **Raw Materials**, **Preparation / Efforts** (OpEx + per-order Efforts Cost), and **Shipping** (OpEx Delivery & Logistics + per-order Shipping Cost) to calculate **Operating Net Profit / (Loss)** and margin %.
   - Keeps **CapEx** cleanly below the line to report **Net Cash Flow after CapEx**.
   - Includes date range (`All Time`, `This Month`, `Last 30 Days`, `Custom`), pool filtering, Revenue vs. Cost bar chart, bucket breakdown, and CSV export.

6. **Pools, Backup & Offline Reliability**
   - **Dual local persistence:** `IndexedDB` primary store with an automatic `localStorage` fallback mirror.
   - **Schema versioning & safe migrations** (`js/schema.js` → `migrateDatabase`) protect user data across app upgrades and imported backups.
   - One-click **JSON Backup & Restore** (with **Merge** or **Replace** preview) and **UTF-8 CSV exports** (with BOM for Excel `₹` display) for the Ledger, Price Catalog, and Product Costing tables.
   - Zero-build static architecture with relative `./` paths for seamless GitHub Pages subdirectory hosting and a cache-first `sw.js` service worker featuring a safe **"Reload Now"** update prompt.

---

## Project Structure

```text
├── .github/workflows/deploy-pages.yml   # GitHub Pages deployment workflow
├── .nojekyll                             # Disables Jekyll processing on Pages
├── assets/
│   ├── icon.svg                          # Botanical Thoma BLOOMS vector emblem
│   ├── apple-touch-icon.png              # 180×180 iOS Home Screen icon
│   ├── icon-192.png                      # 192×192 PWA manifest icon
│   ├── icon-512.png                      # 512×512 PWA manifest icon
│   └── icon-maskable-512.png             # 512×512 maskable adaptive icon
├── js/
│   ├── app.js                            # UI controller & event wiring
│   ├── calculations.js                   # Pool runway, burn rate & BOM/pricing math
│   ├── catalog.js                        # OpEx-derived Item Price Catalog & rate sync
│   ├── charts.js                         # Zero-dependency inline SVG charts
│   ├── format.js                         # Strict en-IN ₹ formatting & CSV helpers
│   ├── schema.js                         # Versioned schema, defaults & migrations
│   └── storage.js                        # IndexedDB + localStorage mirror & backup I/O
├── index.html                            # App shell (relative ./ asset paths)
├── manifest.webmanifest                  # PWA manifest (relative scope/start_url)
├── styles.css                            # Responsive mobile-first brand styles
├── sw.js                                 # Cache-first service worker + update prompt
└── README.md
```

---

## Deploying to a Private GitHub Repo & GitHub Pages

> **Important Note on Private Repositories:** GitHub Pages availability, site visibility (public vs. private access control), and billing depend on your **GitHub plan** for private repositories (for example, GitHub Pro, Team, or Enterprise is generally required to publish Pages from a private repository; on Free plans, Pages typically requires a public repository). Check your repository **Settings → Pages** to confirm what your plan allows.

### Step 1: Push this folder to a private GitHub repository

```bash
cd path/to/Thoma
git init
git add .
git commit -m "Initial Thoma BLOOMS budget & costing PWA"
git branch -M main
git remote add origin https://github.com/<your-username>/<your-repo-name>.git
git push -u origin main
```

### Step 2: Enable GitHub Pages via GitHub Actions

1. Open your repository on GitHub.
2. Go to **Settings → Pages**.
3. Under **Build and deployment → Source**, select **GitHub Actions**.
4. Open the **Actions** tab — the included `.github/workflows/deploy-pages.yml` workflow will automatically run on every push to `main` (and can be triggered manually via **Run workflow**).
5. Once complete, your app will be live at:
   `https://<your-username>.github.io/<your-repo-name>/`

Because every asset, icon, stylesheet, module script, manifest `start_url`/`scope`, and service worker path uses relative `./` paths, the app works cleanly inside the repository subdirectory with no broken links.

### Step 3: Install on Mobile / Desktop

- **Android (Chrome/Edge):** Open the Pages URL → tap the **Install App** button in the header (or browser menu → **Add to Home screen**).
- **iPhone/iPad (Safari):** Open the Pages URL → **Share → Add to Home Screen**.
- **Updates:** When you push a new version, bump `CACHE_NAME` in `sw.js` (e.g., `thoma-blooms-v1.0.1`). Existing users will receive a non-intrusive **"Reload Now"** banner without losing any local data.

---

## Local Preview

Because ES modules and service workers require HTTP (not `file://`), run any lightweight static server inside the project folder:

```bash
# Python 3
python -m http.server 8080

# Or Node.js
npx serve .
```

Then open `http://localhost:8080/`.
