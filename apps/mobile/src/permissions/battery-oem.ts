export type BatteryOem = "XIAOMI" | "VIVO" | "OPPO_FAMILY" | "SAMSUNG" | "GENERIC";

export type BatteryGuideStep = {
  title: string;
  /** Settings path, rendered as a breadcrumb. */
  path: readonly string[];
  detail: string;
};

export type BatteryGuide = {
  oem: BatteryOem;
  /** Human-readable brand family shown in the guide heading. */
  label: string;
  steps: readonly [BatteryGuideStep, BatteryGuideStep];
};

const GUIDES: Readonly<Record<BatteryOem, BatteryGuide>> = {
  XIAOMI: {
    oem: "XIAOMI",
    label: "Xiaomi / Redmi / POCO",
    steps: [
      {
        title: "Turn on Autostart",
        path: ["App info", "Autostart"],
        detail: "Switch Autostart ON so Dravya can restart your shift tracking after the phone clears memory.",
      },
      {
        title: "Remove battery restrictions",
        path: ["App info", "Battery saver", "No restrictions"],
        detail: "Choose \"No restrictions\" so MIUI / HyperOS does not stop Dravya while your route is active.",
      },
    ],
  },
  VIVO: {
    oem: "VIVO",
    label: "Vivo / iQOO",
    steps: [
      {
        title: "Open background power settings",
        path: ["App info", "Battery", "Background power consumption management"],
        detail: "Vivo limits background apps by default. Open the background power page for Dravya.",
      },
      {
        title: "Allow high background power",
        path: ["Background power consumption", "Allow high background power consumption / Unrestricted"],
        detail: "Select the unrestricted option so visit check-ins keep working with the screen off.",
      },
    ],
  },
  OPPO_FAMILY: {
    oem: "OPPO_FAMILY",
    label: "OPPO / realme / OnePlus",
    steps: [
      {
        title: "Allow background activity",
        path: ["App info", "Battery usage", "Allow background activity"],
        detail: "Turn ON \"Allow background activity\" so ColorOS / OxygenOS does not freeze Dravya.",
      },
      {
        title: "Allow auto-launch",
        path: ["App info", "Battery usage", "Allow auto launch"],
        detail: "Turn ON auto-launch so Dravya can resume your active shift after a restart.",
      },
    ],
  },
  SAMSUNG: {
    oem: "SAMSUNG",
    label: "Samsung Galaxy",
    steps: [
      {
        title: "Open battery settings",
        path: ["App info", "Battery"],
        detail: "Open the Battery section on Dravya's App info page.",
      },
      {
        title: "Set to Unrestricted",
        path: ["Battery", "Unrestricted"],
        detail: "Choose \"Unrestricted\" and make sure Dravya is not in Sleeping or Deep sleeping apps.",
      },
    ],
  },
  GENERIC: {
    oem: "GENERIC",
    label: "Android",
    steps: [
      {
        title: "Open app battery usage",
        path: ["App info", "App battery usage"],
        detail: "Open the battery section on Dravya's App info page.",
      },
      {
        title: "Set to Unrestricted",
        path: ["App battery usage", "Unrestricted"],
        detail: "Choose \"Unrestricted\" so Android does not pause Dravya during your shift.",
      },
    ],
  },
};

const MATCHERS: readonly { oem: BatteryOem; names: readonly string[] }[] = [
  { oem: "XIAOMI", names: ["xiaomi", "redmi", "poco"] },
  { oem: "VIVO", names: ["vivo", "iqoo"] },
  { oem: "OPPO_FAMILY", names: ["oppo", "realme", "oneplus"] },
  { oem: "SAMSUNG", names: ["samsung"] },
];

const normalize = (value: string | null | undefined) => (value ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

/** Maps expo-device's Device.manufacturer / Device.brand to tailored "keep app alive" steps (case-insensitive). */
export function getBatteryGuideForDevice(manufacturer: string | null | undefined, brand: string | null | undefined): BatteryGuide {
  const candidates = [normalize(brand), normalize(manufacturer)].filter((v) => v !== "");
  for (const { oem, names } of MATCHERS) {
    if (candidates.some((candidate) => names.some((name) => candidate === name || candidate.startsWith(name)))) {
      return GUIDES[oem];
    }
  }
  return GUIDES.GENERIC;
}
