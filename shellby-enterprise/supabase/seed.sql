-- ============================================================================
-- SHELLBY ENTERPRISE — Initial 26 Indicative General Supplies Seed (USD Cents)
-- Run after supabase/schema.sql in Supabase SQL Editor.
-- ============================================================================

insert into public.products (id, sku, name, category, description, unit_label, price_cents, stock_qty, image_url, featured, is_active)
values
  ('prod-a4-paper', 'SE-STN-001', 'A4 Photocopy Paper (80gsm, 500 Sheets)', 'Office Stationery', 'High-brightness 80gsm multi-function A4 photocopy and laser printing paper.', 'Ream (500 sheets)', 600, 120, 'assets/prod-a4-paper.jpg', true, true),
  ('prod-pens-pencils', 'SE-STN-002', 'Ballpoint Pens & HB Pencils Value Box (24 Pack)', 'Office Stationery', 'Smooth-writing corporate ballpoint pens paired with HB graphite pencils.', 'Box of 24', 850, 85, 'assets/prod-pens-notebooks.jpg', false, true),
  ('prod-exercise-books', 'SE-STN-003', 'Ruled A4 Exercise Books (Pack of 12, 96 Pages)', 'Office Stationery', 'Durable laminated-cover A4 ruled exercise books for schools and training.', 'Pack of 12', 1100, 64, 'assets/prod-pens-notebooks.jpg', false, true),
  ('prod-notebooks', 'SE-STN-004', 'Executive Hardcover Spiral Notebooks (Set of 3)', 'Office Stationery', 'Thick-paper executive hardcover notebooks for boardrooms and offices.', 'Set of 3', 1250, 50, 'assets/prod-pens-notebooks.jpg', false, true),
  ('prod-files-folders', 'SE-STN-005', 'Lever Arch Box Files & Manilla Folders (10 Pack)', 'Office Stationery', 'Heavy-duty spine-labeled lever arch box files and reinforced manilla folders.', 'Pack of 10', 1800, 45, 'assets/prod-files-toner.jpg', false, true),
  ('prod-printing-supplies', 'SE-STN-006', 'Laser Printer Toner & Ink Cartridge Pack', 'Office Stationery', 'High-yield black laser toner and ink replacement kit for office printers.', 'Pack', 4200, 28, 'assets/prod-files-toner.jpg', true, true),

  ('prod-detergents', 'SE-CLN-001', 'Multipurpose Commercial Liquid Detergent (5L)', 'Cleaning & Hygiene', 'Concentrated heavy-duty multipurpose liquid detergent for facilities.', '5L Jerrycan', 950, 75, 'assets/prod-cleaning-liquids.jpg', true, true),
  ('prod-hand-wash', 'SE-CLN-002', 'Antibacterial Liquid Hand Wash (5L Refill)', 'Cleaning & Hygiene', 'Gentle moisturizing antibacterial hand wash for commercial washrooms.', '5L Bottle', 1150, 60, 'assets/prod-cleaning-liquids.jpg', false, true),
  ('prod-disinfectants', 'SE-CLN-003', 'Commercial Surface Disinfectant (5L + Spray)', 'Cleaning & Hygiene', 'Broad-spectrum surface sanitizer paired with a trigger spray bottle.', 'Set', 1300, 54, 'assets/prod-cleaning-liquids.jpg', false, true),
  ('prod-toilet-paper', 'SE-CLN-004', '2-Ply Soft Toilet Paper Rolls (Bale of 40)', 'Cleaning & Hygiene', 'Bulk institutional 40-roll bale of embossed 2-ply virgin tissue rolls.', 'Bale of 40', 1600, 90, 'assets/prod-paper-hygiene.jpg', false, true),
  ('prod-paper-towels', 'SE-CLN-005', 'Z-Fold Commercial Paper Hand Towels (20 Packs)', 'Cleaning & Hygiene', 'Absorbent interleaved Z-fold dispenser paper towels in carton.', 'Carton of 20', 2200, 40, 'assets/prod-paper-hygiene.jpg', false, true),
  ('prod-cleaning-equipment', 'SE-CLN-006', 'Wringer Mop Bucket, Microfiber Mop & Broom Kit', 'Cleaning & Hygiene', 'Commercial wheeled wringer mop bucket with microfiber mop and broom.', 'Complete Kit', 3400, 24, 'assets/prod-paper-hygiene.jpg', false, true),

  ('prod-keyboards', 'SE-IT-001', 'Slim Wireless & USB Office Keyboard', 'Electronics & IT', 'Low-profile quiet-key corporate keyboard with full numeric keypad.', 'Unit', 2400, 42, 'assets/prod-it-peripherals.jpg', true, true),
  ('prod-mice', 'SE-IT-002', 'Ergonomic Optical Wireless Computer Mouse', 'Electronics & IT', 'Contoured 1600-DPI optical wireless mouse with nano USB receiver.', 'Unit', 1400, 65, 'assets/prod-it-peripherals.jpg', false, true),
  ('prod-flash-drives', 'SE-IT-003', '64GB USB 3.0 Metal Flash Drives (Pack of 2)', 'Electronics & IT', 'High-speed brushed metal 64GB USB 3.0 flash drives.', 'Pack of 2', 1650, 70, 'assets/prod-it-peripherals.jpg', false, true),
  ('prod-extension-cables', 'SE-IT-004', '6-Way Surge-Protected Extension Cable (3m)', 'Electronics & IT', 'Heavy-duty 6-outlet surge-protected power strip with 3m cable.', 'Unit', 1500, 55, 'assets/prod-it-peripherals.jpg', false, true),
  ('prod-computer-accessories', 'SE-IT-005', 'Aluminum Laptop Stand & USB-C Hub Bundle', 'Electronics & IT', 'Ventilated aluminum laptop riser paired with USB-C HDMI/USB 3.0 hub.', 'Bundle', 3800, 30, 'assets/web-studio.jpg', false, true),
  ('prod-networking-accessories', 'SE-IT-006', '8-Port Gigabit Switch & Cat6 Patch Cables (5-Pack)', 'Electronics & IT', 'Desktop 8-port Gigabit Ethernet switch bundled with five Cat6 cables.', 'Bundle', 4800, 22, 'assets/sup-electronics.svg', false, true),

  ('prod-safety-boots', 'SE-SAF-001', 'Steel-Toe Industrial Leather Safety Boots', 'Safety Equipment', 'Oil-resistant anti-slip sole leather work boots with steel toe cap.', 'Pair', 4500, 35, 'assets/prod-safety-boots-vest.jpg', true, true),
  ('prod-reflective-jackets', 'SE-SAF-002', 'High-Visibility Reflective Safety Jacket', 'Safety Equipment', 'Fluorescent high-visibility safety jacket with 360-degree reflective strips.', 'Unit', 1200, 110, 'assets/prod-safety-boots-vest.jpg', false, true),
  ('prod-safety-gloves', 'SE-SAF-003', 'Cut-Resistant Nitrile Work Gloves (6 Pairs)', 'Safety Equipment', 'Breathable abrasion and cut-resistant coated industrial work gloves.', 'Pack of 6 Pairs', 1800, 68, 'assets/sup-ppe.jpg', false, true),
  ('prod-protective-equipment', 'SE-SAF-004', 'Complete PPE Kit (Hard Hat, Goggles & Ear Protection)', 'Safety Equipment', 'Workplace safety compliance kit with hard hat, goggles, ear defenders, and first-aid box.', 'Kit', 5200, 32, 'assets/sup-ppe.jpg', false, true),

  ('prod-office-furniture', 'SE-BUS-001', 'Ergonomic Breathable Mesh Office Chair', 'General Business Supplies', 'Adjustable lumbar support executive mesh task chair with height lift.', 'Unit', 11500, 18, 'assets/sup-furniture.svg', true, true),
  ('prod-packaging-materials', 'SE-BUS-002', 'Corrugated Shipping Cartons (20) & Tape Bundle', 'General Business Supplies', 'Double-wall corrugated dispatch cartons paired with packing tape and dispenser.', 'Bundle', 2800, 48, 'assets/sup-packaging.svg', false, true),
  ('prod-storage-equipment', 'SE-BUS-003', '4-Drawer Lockable Steel Filing Storage Cabinet', 'General Business Supplies', 'Powder-coated steel archive filing cabinet with central key lock.', 'Unit', 18500, 12, 'assets/general-supplies.jpg', false, true),
  ('prod-business-essentials', 'SE-BUS-004', 'Executive Desk Essentials & Stapler Bundle', 'General Business Supplies', 'Desk organizer set with heavy-duty stapler, punch, trays, and clips.', 'Kit', 2600, 40, 'assets/sup-office.jpg', false, true)
on conflict (id) do nothing;
