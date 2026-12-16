-- =============================================================================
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
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'products' AND column_name = 'product_code'
  ) THEN
    ALTER TABLE public.products ADD COLUMN product_code text;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'products' AND column_name = 'dosage_form'
  ) THEN
    ALTER TABLE public.products ADD COLUMN dosage_form text;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'products' AND column_name = 'therapy_area'
  ) THEN
    ALTER TABLE public.products ADD COLUMN therapy_area text;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'products' AND column_name = 'secondary_therapy_areas'
  ) THEN
    ALTER TABLE public.products ADD COLUMN secondary_therapy_areas text[] NOT NULL DEFAULT '{}';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'products' AND column_name = 'composition'
  ) THEN
    ALTER TABLE public.products ADD COLUMN composition text;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'products' AND column_name = 'tagline'
  ) THEN
    ALTER TABLE public.products ADD COLUMN tagline text;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'products' AND column_name = 'highlights'
  ) THEN
    ALTER TABLE public.products ADD COLUMN highlights text[] NOT NULL DEFAULT '{}';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'products' AND column_name = 'indications'
  ) THEN
    ALTER TABLE public.products ADD COLUMN indications jsonb NOT NULL DEFAULT '[]'::jsonb;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'products' AND column_name = 'specialty_pitches'
  ) THEN
    ALTER TABLE public.products ADD COLUMN specialty_pitches jsonb NOT NULL DEFAULT '[]'::jsonb;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'products' AND column_name = 'usage_directions'
  ) THEN
    ALTER TABLE public.products ADD COLUMN usage_directions text;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'products' AND column_name = 'image_url'
  ) THEN
    ALTER TABLE public.products ADD COLUMN image_url text;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'products' AND column_name = 'display_order'
  ) THEN
    ALTER TABLE public.products ADD COLUMN display_order integer NOT NULL DEFAULT 100;
  END IF;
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
  'Dravya Amlo 5',
  'Dravya Fevercalm',
  'Dravya GynaeCare',
  'Dravya ImmunoKids',
  'Dravya Metfo 500',
  'Dravya Respira 5'
);
--> statement-breakpoint

INSERT INTO public.products (
  name, packaging, category, default_competitors, is_active,
  product_code, dosage_form, therapy_area, secondary_therapy_areas,
  composition, tagline, highlights, indications, specialty_pitches,
  usage_directions, display_order
) VALUES
  (
    'PneumaFor', 'Respules', 'Respiratory', '[]'::jsonb, true,
    'PFOR', 'Respules', 'Respiratory', '{}'::text[],
    'Formoterol 20 mcg + Budesonide 0.5 mg',
    'Synergism enhances overall efficacy for Asthma & COPD treatment and maintenance.',
    ARRAY['Synergistic Therapy']::text[],
    '["Formoterol acts within minutes for quicker symptom control.","Improves lung function and reduces the frequency of exacerbations.","Dual therapy simplifies treatment and improves patient adherence.","Delivers faster relief and comfort for Asthma and COPD patients."]'::jsonb,
    '[]'::jsonb,
    NULL,
    1
  ),
  (
    'PneumaBud', 'Respules', 'Respiratory', '[]'::jsonb, true,
    'PBUD', 'Respules', 'Respiratory', ARRAY['Pediatrics']::text[],
    'Budesonide 0.5 mg',
    'Targeted airway anti-inflammatory therapy for Asthma & pediatric Croup.',
    ARRAY['Minimal Systemic Absorption']::text[],
    '["Reduces airway inflammation by blocking the release of inflammatory mediators.","Regular usage decreases the number and severity of asthma attacks.","Minimal systemic absorption with fewer side effects.","Indicated for the treatment of Croup in infants and children (12 months to 8 years)."]'::jsonb,
    '[]'::jsonb,
    NULL,
    2
  ),
  (
    'PneumaPra-L', 'Respules', 'Respiratory', '[]'::jsonb, true,
    'PRAL', 'Respules', 'Respiratory', '{}'::text[],
    'Levosalbutamol Sulphate 1.25 mg + Ipratropium Bromide 500 mcg',
    'Synergistic combination for rapid relief in COPD, Acute Asthma & Acute Bronchitis.',
    ARRAY['Dual Bronchodilator']::text[],
    '["Relieves symptoms of COPD, acute asthma, and acute bronchitis.","Eases wheezing and shortness of breath in COPD, chronic bronchitis, and emphysema.","Rapidly relieves bronchospasm in acute asthma exacerbations and acute bronchitis.","Dual agents operate synergistically to enhance overall bronchodilation efficacy."]'::jsonb,
    '[]'::jsonb,
    NULL,
    3
  ),
  (
    'PneumaLev 0.63', 'Respules', 'Respiratory', '[]'::jsonb, true,
    'PLEV-063', 'Respules', 'Respiratory', '{}'::text[],
    'Levosalbutamol Sulphate 0.63 mg',
    'Fast-acting bronchodilation for moderate-to-severe Asthma & COPD.',
    ARRAY['Fast Acting']::text[],
    '["Rapid relief from wet cough, wheezing, shortness of breath, troubled inhalation, sleep disturbance, and chest tightness.","Recommended for older children, adolescents, and adults with moderate-to-severe symptoms.","Ideal step-up when lower doses do not provide sufficient relief."]'::jsonb,
    '[]'::jsonb,
    NULL,
    4
  ),
  (
    'PneumaLev 0.31', 'Respules', 'Pediatrics', '[]'::jsonb, true,
    'PLEV-031', 'Respules', 'Pediatrics', ARRAY['Respiratory']::text[],
    'Levosalbutamol Sulphate 0.31 mg',
    'Gentle nebulization tailored for younger children and milder symptoms.',
    ARRAY['Pediatric Friendly', 'Low Tremor Risk']::text[],
    '["Preferred for younger children, patients with milder symptoms, and those sensitive to tremors or palpitations.","Recommended for trouble sleeping due to shortness of breath, coughing, or wheezing.","Relieves bouts of coughing or wheezing aggravated by colds or flu.","Helps manage post-infection bronchitis and breathing difficulty that hampers play."]'::jsonb,
    '[]'::jsonb,
    NULL,
    5
  ),
  (
    'PneumaNeb 3%', '4 ml Vials', 'Respiratory', '[]'::jsonb, true,
    'PNEB', '4 ml Vials', 'Respiratory', '{}'::text[],
    'Sodium Chloride 3% w/v Hypertonic Inhalation Solution (4 ml Vials)',
    'Sterile, preservative-free hypertonic saline for effective mucus clearance.',
    ARRAY['Sterile', 'Preservative-Free']::text[],
    '["Hypertonic 3% draws water into the airways to loosen thick mucus.","Cystic fibrosis: loosens thick, sticky mucus to improve airway clearance and reduce infections.","Bronchiectasis: hydrates airways to ease mucus expulsion and reduce chronic cough.","Chronic bronchitis: thins mucus and relieves congestion during flare-ups.","COPD exacerbations: supports mucus mobilization and eases breathing."]'::jsonb,
    '[]'::jsonb,
    NULL,
    6
  ),
  (
    'Dramont-LC', 'Tablets', 'Respiratory', '[]'::jsonb, true,
    'DMNT', 'Tablets', 'Respiratory', '{}'::text[],
    'Montelukast 10 mg + Levocetirizine 5 mg',
    'Effective, time-tested anti-allergic combination for Asthma & Allergic Rhinitis.',
    ARRAY['Anti-Allergic']::text[],
    '["Seasonal and perennial allergic rhinitis.","Asthma associated with allergies.","Chronic urticaria (hives).","Relieves sneezing, nasal congestion, watery eyes, and itching."]'::jsonb,
    '[]'::jsonb,
    NULL,
    7
  ),
  (
    'Dramont LC Kid', 'Syrup', 'Pediatrics', '[]'::jsonb, true,
    'DMNS', 'Syrup', 'Pediatrics', ARRAY['Respiratory']::text[],
    'Levocetirizine 2.5 mg + Montelukast 4 mg / 5 ml',
    'Widely used, safe & effective allergy relief for children.',
    ARRAY['Pediatric Safe']::text[],
    '["Relieves pediatric allergy symptoms including runny nose, sneezing, itching, swelling, congestion, and watery eyes.","Effective in managing pediatric asthma and skin allergies."]'::jsonb,
    '[]'::jsonb,
    NULL,
    8
  ),
  (
    'DRAX-LS', 'Syrup', 'Respiratory', '[]'::jsonb, true,
    'DRLS', 'Syrup', 'Respiratory', '{}'::text[],
    'Levosalbutamol 1 mg + Ambroxol 30 mg + Guaifenesin 50 mg',
    'Sugar-free Bronchodilator, Mucolytic & Expectorant for productive cough.',
    ARRAY['Sugar Free', 'Triple Action']::text[],
    '["Treats productive cough associated with bronchospasm in bronchitis, bronchial asthma, and COPD.","Clears tenacious mucus, wheezing, and chest congestion.","Relaxes airway muscles to make breathing easier.","Better therapeutic profile with Levosalbutamol in a sugar-free base."]'::jsonb,
    '[]'::jsonb,
    NULL,
    9
  ),
  (
    'DRAX-LS Junior', 'Drops', 'Pediatrics', '[]'::jsonb, true,
    'DRLJ', 'Drops', 'Pediatrics', ARRAY['Respiratory']::text[],
    'Levosalbutamol 0.25 mg + Ambroxol 7.5 mg + Guaifenesin 12.5 mg',
    'Safe & effective pediatric relief that makes it easier for children to breathe.',
    ARRAY['Pediatric Drops']::text[],
    '["Effective in treating productive cough in children with bronchitis and asthma.","Reduces chest congestion and addresses bronchospasm.","Improves airflow and eases breathing."]'::jsonb,
    '[]'::jsonb,
    NULL,
    10
  ),
  (
    'DRAX-DX', 'Syrup', 'Respiratory', '[]'::jsonb, true,
    'DRDS', 'Syrup', 'Respiratory', '{}'::text[],
    'Phenylephrine 5 mg + Chlorpheniramine Maleate (CPM) 2 mg + Dextromethorphan HBr 10 mg',
    'Sugar-free multi-symptom relief for dry cough, common cold & allergy.',
    ARRAY['Sugar Free', 'Dry Cough']::text[],
    '["Clears stuffy nose and improves breathing.","Eases sneezing, runny nose, and watery eyes.","Controls dry, unproductive cough.","Addresses multiple cold and allergy symptoms in one sugar-free formulation."]'::jsonb,
    '[]'::jsonb,
    NULL,
    11
  ),
  (
    'DROFOL B12', 'Tablets', 'Gynaecology', '[]'::jsonb, true,
    'DROFOL', 'Tablets', 'Gynaecology', '{}'::text[],
    'Calcium L-5-Methyltetrahydrofolate 1 mg (1000 mcg) + Mecobalamin 1500 mcg + Pyridoxal 5-Phosphate 0.5 mg (500 mcg)',
    'Essential active-form nutrients — Once Daily for pregnancy & metabolic health.',
    ARRAY['Once Daily', 'Active Form']::text[],
    '["Delivers active-form folate, B12, and B6 for superior absorption and bioavailability.","Supports healthy blood formation, metabolic processes, and nerve function."]'::jsonb,
    '[{"specialty":"Gynaecology","title":"First-Trimester Pregnancy Care","points":["Supports maternal health and fetal development during the crucial first trimester.","Plays a key role in preventing neural tube defects and supporting healthy blood formation.","Safe, effective active-form nutrition to support a healthy pregnancy."]},{"specialty":"Physician","title":"Metabolic & Nerve Health","points":["Regular once-daily intake corrects vital nutrient deficiencies and improves metabolic health.","Helps reduce risk factors in chronic conditions like diabetes and cardiovascular disease.","Supports nerve repair and healthy neurotransmitter function."]}]'::jsonb,
    'One tablet once daily, or as directed by the physician.',
    12
  ),
  (
    'ZYVIFOL FORTE', 'Tablets', 'Gynaecology', '[]'::jsonb, true,
    'ZYVI', 'Tablets', 'Gynaecology', '{}'::text[],
    'Ferrous Ascorbate + Folic Acid + Mecobalamin 1500 mcg + Zinc 22.5 mg',
    'Complete pregnancy nutrient support strengthened with Mecobalamin & Zinc.',
    ARRAY['4 Specific Nutrients', 'Pregnancy Care']::text[],
    '["4 targeted pregnancy nutrients: Ferrous Ascorbate, Folic Acid, Mecobalamin (1500 mcg), and Zinc (22.5 mg).","Mecobalamin: addresses widespread low maternal Vitamin B12 status in Indian pregnancies linked to adverse maternal and child outcomes.","Zinc: clinically linked to improved neonatal immune status and reduced early neonatal morbidity and infant infections.","Ferrous Ascorbate & Folic Acid support optimal maternal hemoglobin and fetal growth."]'::jsonb,
    '[]'::jsonb,
    NULL,
    13
  ),
  (
    'ExaPro', '5 ml Suspension', 'Gastro', '[]'::jsonb, true,
    'EXAP', '5 ml Suspension', 'Gastro', ARRAY['Gynaecology']::text[],
    'Bacillus Clausii 2 Billion Spores / 5 ml Oral Suspension',
    '2 Billion poly-antibiotic resistant spores for healthy gut & flora balance.',
    ARRAY['2 Billion Spores', 'Poly-Antibiotic Resistant']::text[],
    '["Helps maintain gut barrier integrity and balanced flora.","Prevents antibiotic-associated diarrhea and gut flora imbalance."]'::jsonb,
    '[{"specialty":"Gastro & General","title":"Gut Immunity & Digestive Care","points":["Maintains gut barrier integrity and stimulates antibody & cytokine immune defense.","Prevents antibiotic-associated diarrhea.","Supports management of diarrhea, IBS, and inflammatory bowel disease."]},{"specialty":"Gynaecology","title":"Women''s Flora & IVF Support","points":["Prevents antibiotic-induced diarrhea and flora disruption.","Probiotic support for recurrent vaginitis, urinary tract infections, and pelvic inflammatory disease (PID).","Supports healthy microbiome balance in preterm birth care (cervical stitch) and during IVF hormonal/antibiotic protocols."]}]'::jsonb,
    '1. Break away one 5 ml mini-bottle from the strip.  2. Shake well before use.  3. Twist cap to open.  4. Squeeze directly to drink.',
    14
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
  updated_at = now();
