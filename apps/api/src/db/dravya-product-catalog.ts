import type { DbClient } from "./types.ts";

/**
 * The real Dravya Healthcare catalog (migration 0023).
 * `packaging` is the dosage form (the products table still requires it).
 * `image_url` is intentionally absent so a re-seed never clears a pack photo uploaded later.
 * The six old dev placeholders are deactivated by name and never inserted again.
 */

export const LEGACY_DEV_PRODUCT_NAMES = [
  "Dravya Amlo 5",
  "Dravya Fevercalm",
  "Dravya GynaeCare",
  "Dravya ImmunoKids",
  "Dravya Metfo 500",
  "Dravya Respira 5",
] as const;

export type DravyaProductSeed = {
  name: string;
  productCode: string;
  dosageForm: string;
  therapyArea: string;
  secondaryTherapyAreas: readonly string[];
  highlights: readonly string[];
  composition: string;
  tagline: string;
  indications: readonly string[];
  specialtyPitches: readonly { specialty: string; title: string; points: readonly string[] }[];
  usageDirections: string | null;
  displayOrder: number;
};

const pitch = (specialty: string, title: string, points: readonly string[]) => ({ specialty, title, points });

export const DRAVYA_PRODUCT_CATALOG: readonly DravyaProductSeed[] = [
  {
    name: "PneumaFor",
    productCode: "PFOR",
    dosageForm: "Respules",
    therapyArea: "Respiratory",
    secondaryTherapyAreas: [],
    highlights: ["Synergistic Therapy"],
    composition: "Formoterol 20 mcg + Budesonide 0.5 mg",
    tagline: "Synergism enhances overall efficacy for Asthma & COPD treatment and maintenance.",
    indications: [
      "Formoterol acts within minutes for quicker symptom control.",
      "Improves lung function and reduces the frequency of exacerbations.",
      "Dual therapy simplifies treatment and improves patient adherence.",
      "Delivers faster relief and comfort for Asthma and COPD patients.",
    ],
    specialtyPitches: [],
    usageDirections: null,
    displayOrder: 1,
  },
  {
    name: "PneumaBud",
    productCode: "PBUD",
    dosageForm: "Respules",
    therapyArea: "Respiratory",
    secondaryTherapyAreas: ["Pediatrics"],
    highlights: ["Minimal Systemic Absorption"],
    composition: "Budesonide 0.5 mg",
    tagline: "Targeted airway anti-inflammatory therapy for Asthma & pediatric Croup.",
    indications: [
      "Reduces airway inflammation by blocking the release of inflammatory mediators.",
      "Regular usage decreases the number and severity of asthma attacks.",
      "Minimal systemic absorption with fewer side effects.",
      "Indicated for the treatment of Croup in infants and children (12 months to 8 years).",
    ],
    specialtyPitches: [],
    usageDirections: null,
    displayOrder: 2,
  },
  {
    name: "PneumaPra-L",
    productCode: "PRAL",
    dosageForm: "Respules",
    therapyArea: "Respiratory",
    secondaryTherapyAreas: [],
    highlights: ["Dual Bronchodilator"],
    composition: "Levosalbutamol Sulphate 1.25 mg + Ipratropium Bromide 500 mcg",
    tagline: "Synergistic combination for rapid relief in COPD, Acute Asthma & Acute Bronchitis.",
    indications: [
      "Relieves symptoms of COPD, acute asthma, and acute bronchitis.",
      "Eases wheezing and shortness of breath in COPD, chronic bronchitis, and emphysema.",
      "Rapidly relieves bronchospasm in acute asthma exacerbations and acute bronchitis.",
      "Dual agents operate synergistically to enhance overall bronchodilation efficacy.",
    ],
    specialtyPitches: [],
    usageDirections: null,
    displayOrder: 3,
  },
  {
    name: "PneumaLev 0.63",
    productCode: "PLEV-063",
    dosageForm: "Respules",
    therapyArea: "Respiratory",
    secondaryTherapyAreas: [],
    highlights: ["Fast Acting"],
    composition: "Levosalbutamol Sulphate 0.63 mg",
    tagline: "Fast-acting bronchodilation for moderate-to-severe Asthma & COPD.",
    indications: [
      "Rapid relief from wet cough, wheezing, shortness of breath, troubled inhalation, sleep disturbance, and chest tightness.",
      "Recommended for older children, adolescents, and adults with moderate-to-severe symptoms.",
      "Ideal step-up when lower doses do not provide sufficient relief.",
    ],
    specialtyPitches: [],
    usageDirections: null,
    displayOrder: 4,
  },
  {
    name: "PneumaLev 0.31",
    productCode: "PLEV-031",
    dosageForm: "Respules",
    therapyArea: "Pediatrics",
    secondaryTherapyAreas: ["Respiratory"],
    highlights: ["Pediatric Friendly", "Low Tremor Risk"],
    composition: "Levosalbutamol Sulphate 0.31 mg",
    tagline: "Gentle nebulization tailored for younger children and milder symptoms.",
    indications: [
      "Preferred for younger children, patients with milder symptoms, and those sensitive to tremors or palpitations.",
      "Recommended for trouble sleeping due to shortness of breath, coughing, or wheezing.",
      "Relieves bouts of coughing or wheezing aggravated by colds or flu.",
      "Helps manage post-infection bronchitis and breathing difficulty that hampers play.",
    ],
    specialtyPitches: [],
    usageDirections: null,
    displayOrder: 5,
  },
  {
    name: "PneumaNeb 3%",
    productCode: "PNEB",
    dosageForm: "4 ml Vials",
    therapyArea: "Respiratory",
    secondaryTherapyAreas: [],
    highlights: ["Sterile", "Preservative-Free"],
    composition: "Sodium Chloride 3% w/v Hypertonic Inhalation Solution (4 ml Vials)",
    tagline: "Sterile, preservative-free hypertonic saline for effective mucus clearance.",
    indications: [
      "Hypertonic 3% draws water into the airways to loosen thick mucus.",
      "Cystic fibrosis: loosens thick, sticky mucus to improve airway clearance and reduce infections.",
      "Bronchiectasis: hydrates airways to ease mucus expulsion and reduce chronic cough.",
      "Chronic bronchitis: thins mucus and relieves congestion during flare-ups.",
      "COPD exacerbations: supports mucus mobilization and eases breathing.",
    ],
    specialtyPitches: [],
    usageDirections: null,
    displayOrder: 6,
  },
  {
    name: "Dramont-LC",
    productCode: "DMNT",
    dosageForm: "Tablets",
    therapyArea: "Respiratory",
    secondaryTherapyAreas: [],
    highlights: ["Anti-Allergic"],
    composition: "Montelukast 10 mg + Levocetirizine 5 mg",
    tagline: "Effective, time-tested anti-allergic combination for Asthma & Allergic Rhinitis.",
    indications: [
      "Seasonal and perennial allergic rhinitis.",
      "Asthma associated with allergies.",
      "Chronic urticaria (hives).",
      "Relieves sneezing, nasal congestion, watery eyes, and itching.",
    ],
    specialtyPitches: [],
    usageDirections: null,
    displayOrder: 7,
  },
  {
    name: "Dramont LC Kid",
    productCode: "DMNS",
    dosageForm: "Syrup",
    therapyArea: "Pediatrics",
    secondaryTherapyAreas: ["Respiratory"],
    highlights: ["Pediatric Safe"],
    composition: "Levocetirizine 2.5 mg + Montelukast 4 mg / 5 ml",
    tagline: "Widely used, safe & effective allergy relief for children.",
    indications: [
      "Relieves pediatric allergy symptoms including runny nose, sneezing, itching, swelling, congestion, and watery eyes.",
      "Effective in managing pediatric asthma and skin allergies.",
    ],
    specialtyPitches: [],
    usageDirections: null,
    displayOrder: 8,
  },
  {
    name: "DRAX-LS",
    productCode: "DRLS",
    dosageForm: "Syrup",
    therapyArea: "Respiratory",
    secondaryTherapyAreas: [],
    highlights: ["Sugar Free", "Triple Action"],
    composition: "Levosalbutamol 1 mg + Ambroxol 30 mg + Guaifenesin 50 mg",
    tagline: "Sugar-free Bronchodilator, Mucolytic & Expectorant for productive cough.",
    indications: [
      "Treats productive cough associated with bronchospasm in bronchitis, bronchial asthma, and COPD.",
      "Clears tenacious mucus, wheezing, and chest congestion.",
      "Relaxes airway muscles to make breathing easier.",
      "Better therapeutic profile with Levosalbutamol in a sugar-free base.",
    ],
    specialtyPitches: [],
    usageDirections: null,
    displayOrder: 9,
  },
  {
    name: "DRAX-LS Junior",
    productCode: "DRLJ",
    dosageForm: "Drops",
    therapyArea: "Pediatrics",
    secondaryTherapyAreas: ["Respiratory"],
    highlights: ["Pediatric Drops"],
    composition: "Levosalbutamol 0.25 mg + Ambroxol 7.5 mg + Guaifenesin 12.5 mg",
    tagline: "Safe & effective pediatric relief that makes it easier for children to breathe.",
    indications: [
      "Effective in treating productive cough in children with bronchitis and asthma.",
      "Reduces chest congestion and addresses bronchospasm.",
      "Improves airflow and eases breathing.",
    ],
    specialtyPitches: [],
    usageDirections: null,
    displayOrder: 10,
  },
  {
    name: "DRAX-DX",
    productCode: "DRDS",
    dosageForm: "Syrup",
    therapyArea: "Respiratory",
    secondaryTherapyAreas: [],
    highlights: ["Sugar Free", "Dry Cough"],
    composition: "Phenylephrine 5 mg + Chlorpheniramine Maleate (CPM) 2 mg + Dextromethorphan HBr 10 mg",
    tagline: "Sugar-free multi-symptom relief for dry cough, common cold & allergy.",
    indications: [
      "Clears stuffy nose and improves breathing.",
      "Eases sneezing, runny nose, and watery eyes.",
      "Controls dry, unproductive cough.",
      "Addresses multiple cold and allergy symptoms in one sugar-free formulation.",
    ],
    specialtyPitches: [],
    usageDirections: null,
    displayOrder: 11,
  },
  {
    name: "DROFOL B12",
    productCode: "DROFOL",
    dosageForm: "Tablets",
    therapyArea: "Gynaecology",
    secondaryTherapyAreas: [],
    highlights: ["Once Daily", "Active Form"],
    composition: "Calcium L-5-Methyltetrahydrofolate 1 mg (1000 mcg) + Mecobalamin 1500 mcg + Pyridoxal 5-Phosphate 0.5 mg (500 mcg)",
    tagline: "Essential active-form nutrients \u2014 Once Daily for pregnancy & metabolic health.",
    indications: [
      "Delivers active-form folate, B12, and B6 for superior absorption and bioavailability.",
      "Supports healthy blood formation, metabolic processes, and nerve function.",
    ],
    specialtyPitches: [
      pitch("Gynaecology", "First-Trimester Pregnancy Care", [
        "Supports maternal health and fetal development during the crucial first trimester.",
        "Plays a key role in preventing neural tube defects and supporting healthy blood formation.",
        "Safe, effective active-form nutrition to support a healthy pregnancy.",
      ]),
      pitch("Physician", "Metabolic & Nerve Health", [
        "Regular once-daily intake corrects vital nutrient deficiencies and improves metabolic health.",
        "Helps reduce risk factors in chronic conditions like diabetes and cardiovascular disease.",
        "Supports nerve repair and healthy neurotransmitter function.",
      ]),
    ],
    usageDirections: "One tablet once daily, or as directed by the physician.",
    displayOrder: 12,
  },
  {
    name: "ZYVIFOL FORTE",
    productCode: "ZYVI",
    dosageForm: "Tablets",
    therapyArea: "Gynaecology",
    secondaryTherapyAreas: [],
    highlights: ["4 Specific Nutrients", "Pregnancy Care"],
    composition: "Ferrous Ascorbate + Folic Acid + Mecobalamin 1500 mcg + Zinc 22.5 mg",
    tagline: "Complete pregnancy nutrient support strengthened with Mecobalamin & Zinc.",
    indications: [
      "4 targeted pregnancy nutrients: Ferrous Ascorbate, Folic Acid, Mecobalamin (1500 mcg), and Zinc (22.5 mg).",
      "Mecobalamin: addresses widespread low maternal Vitamin B12 status in Indian pregnancies linked to adverse maternal and child outcomes.",
      "Zinc: clinically linked to improved neonatal immune status and reduced early neonatal morbidity and infant infections.",
      "Ferrous Ascorbate & Folic Acid support optimal maternal hemoglobin and fetal growth.",
    ],
    specialtyPitches: [],
    usageDirections: null,
    displayOrder: 13,
  },
  {
    name: "ExaPro",
    productCode: "EXAP",
    dosageForm: "5 ml Suspension",
    therapyArea: "Gastro",
    secondaryTherapyAreas: ["Gynaecology"],
    highlights: ["2 Billion Spores", "Poly-Antibiotic Resistant"],
    composition: "Bacillus Clausii 2 Billion Spores / 5 ml Oral Suspension",
    tagline: "2 Billion poly-antibiotic resistant spores for healthy gut & flora balance.",
    indications: [
      "Helps maintain gut barrier integrity and balanced flora.",
      "Prevents antibiotic-associated diarrhea and gut flora imbalance.",
    ],
    specialtyPitches: [
      pitch("Gastro & General", "Gut Immunity & Digestive Care", [
        "Maintains gut barrier integrity and stimulates antibody & cytokine immune defense.",
        "Prevents antibiotic-associated diarrhea.",
        "Supports management of diarrhea, IBS, and inflammatory bowel disease.",
      ]),
      pitch("Gynaecology", "Women's Flora & IVF Support", [
        "Prevents antibiotic-induced diarrhea and flora disruption.",
        "Probiotic support for recurrent vaginitis, urinary tract infections, and pelvic inflammatory disease (PID).",
        "Supports healthy microbiome balance in preterm birth care (cervical stitch) and during IVF hormonal/antibiotic protocols.",
      ]),
    ],
    usageDirections: "1. Break away one 5 ml mini-bottle from the strip.  2. Shake well before use.  3. Twist cap to open.  4. Squeeze directly to drink.",
    displayOrder: 14,
  },
];

const sqlText = (value: string) => `'${value.replaceAll("'", "''")}'`;

const sqlTextArray = (values: readonly string[]) =>
  values.length === 0 ? `'{}'::text[]` : `ARRAY[${values.map(sqlText).join(", ")}]::text[]`;

const sqlJson = (value: unknown) => `${sqlText(JSON.stringify(value))}::jsonb`;

function valuesRow(product: DravyaProductSeed): string {
  const pitches = product.specialtyPitches.map((item) => ({
    specialty: item.specialty,
    title: item.title,
    points: [...item.points],
  }));
  return `  (
    ${sqlText(product.name)}, ${sqlText(product.dosageForm)}, ${sqlText(product.therapyArea)}, '[]'::jsonb, true,
    ${sqlText(product.productCode)}, ${sqlText(product.dosageForm)}, ${sqlText(product.therapyArea)}, ${sqlTextArray(product.secondaryTherapyAreas)},
    ${sqlText(product.composition)},
    ${sqlText(product.tagline)},
    ${sqlTextArray(product.highlights)},
    ${sqlJson([...product.indications])},
    ${sqlJson(pitches)},
    ${product.usageDirections === null ? "NULL" : sqlText(product.usageDirections)},
    ${product.displayOrder}
  )`;
}

const COLUMN_GUARDS: readonly { column: string; ddl: string }[] = [
  { column: "product_code", ddl: "ALTER TABLE public.products ADD COLUMN product_code text;" },
  { column: "dosage_form", ddl: "ALTER TABLE public.products ADD COLUMN dosage_form text;" },
  { column: "therapy_area", ddl: "ALTER TABLE public.products ADD COLUMN therapy_area text;" },
  {
    column: "secondary_therapy_areas",
    ddl: "ALTER TABLE public.products ADD COLUMN secondary_therapy_areas text[] NOT NULL DEFAULT '{}';",
  },
  { column: "composition", ddl: "ALTER TABLE public.products ADD COLUMN composition text;" },
  { column: "tagline", ddl: "ALTER TABLE public.products ADD COLUMN tagline text;" },
  { column: "highlights", ddl: "ALTER TABLE public.products ADD COLUMN highlights text[] NOT NULL DEFAULT '{}';" },
  {
    column: "indications",
    ddl: "ALTER TABLE public.products ADD COLUMN indications jsonb NOT NULL DEFAULT '[]'::jsonb;",
  },
  {
    column: "specialty_pitches",
    ddl: "ALTER TABLE public.products ADD COLUMN specialty_pitches jsonb NOT NULL DEFAULT '[]'::jsonb;",
  },
  { column: "usage_directions", ddl: "ALTER TABLE public.products ADD COLUMN usage_directions text;" },
  { column: "image_url", ddl: "ALTER TABLE public.products ADD COLUMN image_url text;" },
  {
    column: "display_order",
    ddl: "ALTER TABLE public.products ADD COLUMN display_order integer NOT NULL DEFAULT 100;",
  },
];

/**
 * Full text of drizzle/0023_dravya_product_catalog.sql.
 * The committed file must match this string (the catalog test checks). No product row is deleted.
 */
export function renderMigration0023(): string {
  const guards = COLUMN_GUARDS.map(
    (column) => `  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'products' AND column_name = '${column.column}'
  ) THEN
    ${column.ddl}
  END IF;`,
  ).join("\n");

  const legacy = LEGACY_DEV_PRODUCT_NAMES.map((name) => `  ${sqlText(name)}`).join(",\n");
  const values = DRAVYA_PRODUCT_CATALOG.map(valuesRow).join(",\n");

  return `-- =============================================================================
-- Dravya 0023: real 14-product Healthcare catalog.
--
-- No new table (public still has 50 tables). Existing product rows are never
-- deleted: historical visits, shelf counts, and samples keep their foreign keys.
-- The six dev placeholders are marked is_active = false. The 14 real brands are
-- upserted on product_code (unique where not null) and left active.
-- image_url stays untouched so a later admin pack photo is not cleared on re-run.
-- =============================================================================

DO $$
BEGIN
${guards}
END
$$;
--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS products_product_code_key
  ON public.products (product_code)
  WHERE product_code IS NOT NULL;
--> statement-breakpoint

ALTER TABLE public.products
  DROP CONSTRAINT IF EXISTS products_indications_array,
  ADD CONSTRAINT products_indications_array CHECK (jsonb_typeof(indications) = 'array'),
  DROP CONSTRAINT IF EXISTS products_specialty_pitches_array,
  ADD CONSTRAINT products_specialty_pitches_array CHECK (jsonb_typeof(specialty_pitches) = 'array'),
  DROP CONSTRAINT IF EXISTS products_display_order_non_negative,
  ADD CONSTRAINT products_display_order_non_negative CHECK (display_order >= 0),
  DROP CONSTRAINT IF EXISTS products_product_code_length,
  ADD CONSTRAINT products_product_code_length CHECK (product_code IS NULL OR length(btrim(product_code)) BETWEEN 2 AND 32);
--> statement-breakpoint

UPDATE public.products
SET is_active = false,
    updated_at = now()
WHERE name IN (
${legacy}
);
--> statement-breakpoint

INSERT INTO public.products (
  name, packaging, category, default_competitors, is_active,
  product_code, dosage_form, therapy_area, secondary_therapy_areas,
  composition, tagline, highlights, indications, specialty_pitches,
  usage_directions, display_order
) VALUES
${values}
ON CONFLICT (product_code) WHERE product_code IS NOT NULL
DO UPDATE SET
  name = EXCLUDED.name,
  packaging = EXCLUDED.packaging,
  category = EXCLUDED.category,
  is_active = true,
  dosage_form = EXCLUDED.dosage_form,
  therapy_area = EXCLUDED.therapy_area,
  secondary_therapy_areas = EXCLUDED.secondary_therapy_areas,
  composition = EXCLUDED.composition,
  tagline = EXCLUDED.tagline,
  highlights = EXCLUDED.highlights,
  indications = EXCLUDED.indications,
  specialty_pitches = EXCLUDED.specialty_pitches,
  usage_directions = EXCLUDED.usage_directions,
  display_order = EXCLUDED.display_order,
  updated_at = now();
`;
}

/** Dev seeds call this after migrations so a re-seed keeps the 14 brands and never revives the placeholders. */
export async function upsertDravyaProductCatalog(client: Pick<DbClient, "query">): Promise<void> {
  await client.query(
    `UPDATE public.products
     SET is_active = false, updated_at = now()
     WHERE name = ANY($1::text[])`,
    [[...LEGACY_DEV_PRODUCT_NAMES]],
  );

  for (const product of DRAVYA_PRODUCT_CATALOG) {
    const pitches = product.specialtyPitches.map((item) => ({
      specialty: item.specialty,
      title: item.title,
      points: [...item.points],
    }));
    await client.query(
      `INSERT INTO public.products (
         name, packaging, category, default_competitors, is_active,
         product_code, dosage_form, therapy_area, secondary_therapy_areas,
         composition, tagline, highlights, indications, specialty_pitches,
         usage_directions, display_order
       ) VALUES (
         $1, $2, $3, '[]'::jsonb, true,
         $4, $5, $6, $7::text[],
         $8, $9, $10::text[], $11::jsonb, $12::jsonb,
         $13, $14
       )
       ON CONFLICT (product_code) WHERE product_code IS NOT NULL
       DO UPDATE SET
         name = EXCLUDED.name,
         packaging = EXCLUDED.packaging,
         category = EXCLUDED.category,
         is_active = true,
         dosage_form = EXCLUDED.dosage_form,
         therapy_area = EXCLUDED.therapy_area,
         secondary_therapy_areas = EXCLUDED.secondary_therapy_areas,
         composition = EXCLUDED.composition,
         tagline = EXCLUDED.tagline,
         highlights = EXCLUDED.highlights,
         indications = EXCLUDED.indications,
         specialty_pitches = EXCLUDED.specialty_pitches,
         usage_directions = EXCLUDED.usage_directions,
         display_order = EXCLUDED.display_order,
         updated_at = now()`,
      [
        product.name,
        product.dosageForm,
        product.therapyArea,
        product.productCode,
        product.dosageForm,
        product.therapyArea,
        [...product.secondaryTherapyAreas],
        product.composition,
        product.tagline,
        [...product.highlights],
        JSON.stringify([...product.indications]),
        JSON.stringify(pitches),
        product.usageDirections,
        product.displayOrder,
      ],
    );
  }
}
