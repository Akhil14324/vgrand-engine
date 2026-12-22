import {
  CAMERA_MOVES, CAMERA_POSITIONS, SHOT_TYPES, guideSceneSchema, guideSchema, newSceneId, normalizeGuide, speechSeconds, splitBeats, wordCount,
  type CameraMove, type CameraPosition, type CharOutfit, type Guide, type GuideAspect, type GuideScene, type LocationType, type PropIcon, type ShotType, type TransitionType,
} from "./shooting-guide";
import { scriptLang, type GuideLang } from "./shooting-guide-i18n";

/**
 * The built-in (no AI model) planner. It reads the script by rules: sentence beats
 * become scenes, keywords pick the location, props, people and overlays, and the
 * shot list follows a hook, build, call-to-action rhythm. English and Telugu
 * scripts get instructions in their own language. It is used when no AI key is
 * set, when the user asks for the free mode, and as the fallback when a model's
 * answer is unusable.
 */

type Domain = "hospital" | "realestate" | "social" | "promo" | "general";

/** Word-boundary match for Latin words, plain match for Telugu (JS \b does not work there). */
const kw = (en: string, te: string) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${en})(?![\\p{L}\\p{N}])|(?:${te})`, "iu");
const kwg = (en: string, te: string) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${en})(?![\\p{L}\\p{N}])|(?:${te})`, "giu");

const HOSPITAL = (flags: "g" | "") => (flags ? kwg : kw)(
  "hospital|clinic|doctors?|nurses?|patients?|surgery|surgeon|treatments?|healthcare|health care|medical|ward|icu|appointments?|diagnos\\w*|check-?ups?|emergency|pharmacy|cardiac|dental|specialists?",
  "ఆసుపత్రి|హాస్పిటల్|క్లినిక్|డాక్టర్|వైద్య|నర్సు|రోగి|పేషెంట్|చికిత్స|సర్జరీ|శస్త్ర|అపాయింట్|ఎమర్జెన్సీ|ఆరోగ్య",
);
const REALESTATE = kwg(
  "apartments?|flats?|villas?|plots?|bhk|rera|gated|township|sq\\.? ?ft|possession|real estate|residency|tower|builder|homes?",
  "అపార్ట్|ఫ్లాట్|విల్లా|ప్లాట్|రేరా|గేటెడ్|ఇల్లు|గృహ|నివాస",
);
const SOCIAL = kwg(
  "reels?|instagram|followers?|content|creators?|subscribe|youtube|channel|social media|posts?|viral|hashtags?|likes?",
  "రీల్|ఇన్‌స్టా|ఇన్స్టా|ఫాలోయర్|కంటెంట్|సబ్‌స్క్రైబ్|సబ్స్క్రైబ్|యూట్యూబ్|సోషల్ మీడియా|వైరల్",
);
const PROMO = kwg(
  "offers?|sale|discount|shop|store|collection|product|buy|order|festival|limited|launch|brand|new arrival|free delivery|combo",
  "ఆఫర్|సేల్|డిస్కౌంట్|షాప్|స్టోర్|కలెక్షన్|ప్రొడక్ట్|కొనండి|ఆర్డర్|పండుగ|లాంచ్|బ్రాండ్",
);

export function detectDomain(script: string): Domain {
  const n = (r: RegExp) => script.match(r)?.length ?? 0;
  const scores: [Domain, number][] = [["hospital", n(HOSPITAL("g"))], ["realestate", n(REALESTATE)], ["social", n(SOCIAL)], ["promo", n(PROMO)]];
  scores.sort((a, b) => b[1] - a[1]);
  return scores[0]![1] >= 2 ? scores[0]![0] : "general";
}

const LOCATION_RULES: { type: LocationType; words: RegExp }[] = [
  { type: "building_exterior", words: kw("tower|apartments?|high-?rise|skyscraper|project|launch|flats?|building|complex|township|gated|residency", "టవర్|అపార్ట్|ఫ్లాట్|ప్రాజెక్ట్|భవనం|కమ్యూనిటీ|గేటెడ్") },
  { type: "house_exterior", words: kw("villas?|bungalow|independent house|farmhouse|plots?|garden|compound|gate", "విల్లా|బంగ్లా|ప్లాట్|తోట|గేటు") },
  { type: "living_room", words: kw("living room|hall|sofa|interior|spacious|home tour|bhk|master", "లివింగ్|హాల్|సోఫా|ఇంటీరియర్|విశాలమైన") },
  { type: "kitchen", words: kw("kitchen|modular|cooking|dining", "వంటగది|కిచెన్|డైనింగ్") },
  { type: "bedroom", words: kw("bedroom|master suite|sleep", "బెడ్‌రూమ్|బెడ్రూమ్|పడక") },
  { type: "office", words: kw("office|desk|laptop|team|work|meeting|client|consult|agent|call us|brochure", "ఆఫీస్|కార్యాలయం|టీమ్|మీటింగ్|క్లయింట్|కన్సల్ట్|ఏజెంట్|కాల్ చేయండి") },
  { type: "store", words: kw("store|shop|showroom|sale|offer|discount|product|collection|order|buy", "స్టోర్|షాప్|షోరూమ్|సేల్|ఆఫర్|డిస్కౌంట్|ప్రొడక్ట్|కలెక్షన్|ఆర్డర్|కొనండి") },
  { type: "street", words: kw("road|street|city|metro|highway|location|nearby|connectivity|junction|airport", "రోడ్|వీధి|నగరం|మెట్రో|హైవే|జంక్షన్|ఎయిర్‌పోర్ట్|సమీపంలో") },
  { type: "outdoor", words: kw("park|playground|clubhouse|pool|swimming|greenery|lawn|jogging|amenit\\w*", "పార్క్|క్లబ్‌హౌస్|క్లబ్ హౌస్|స్విమ్మింగ్|పచ్చదనం|ఆటస్థలం") },
];
const HOSPITAL_ROOM = HOSPITAL("");

const PROP_RULES: { icon: PropIcon; words: RegExp; domains?: Domain[] }[] = [
  { icon: "medical", words: kw("hospital|clinic|medical|health\\w*|care|treatments?|surgery|emergency", "ఆసుపత్రి|హాస్పిటల్|క్లినిక్|వైద్య|ఆరోగ్య|చికిత్స|సర్జరీ"), domains: ["hospital"] },
  { icon: "stethoscope", words: kw("doctors?|nurses?|patients?|check-?ups?|consult\\w*|diagnos\\w*|specialists?", "డాక్టర్|నర్సు|రోగి|పేషెంట్|కన్సల్ట్|పరీక్ష"), domains: ["hospital"] },
  { icon: "monitor", words: kw("heart|icu|cardiac|monitor|scan|ecg|emergency", "గుండె|ఐసీయూ|స్కాన్|మానిటర్|ఎమర్జెన్సీ"), domains: ["hospital"] },
  { icon: "wheelchair", words: kw("accessible|ambulance|wheelchair|emergency|24/7", "అంబులెన్స్|వీల్‌చైర్|24/7"), domains: ["hospital"] },
  { icon: "key", words: kw("keys?|handover|possession", "తాళం|తాళాలు|హ్యాండోవర్|స్వాధీనం") },
  { icon: "money", words: kw("price|lakhs?|crores?|rs\\.?|emi|loan|discount|offer|rate|payment|investment|fees?|cost|free", "ధర|లక్ష|కోట్ల?|రూ\\.?|ఈఎంఐ|రుణం|డిస్కౌంట్|ఆఫర్|చెల్లింపు|పెట్టుబడి|ఫీజు|ఉచిత") },
  { icon: "phone", words: kw("call|whatsapp|contact|phone|dm|message|book|visit|enquire|helpline", "కాల్|వాట్సాప్|సంప్రదించ|ఫోన్|బుక్|విజిట్|హెల్ప్‌లైన్") },
  { icon: "ring_light", words: kw("reels?|instagram|content|creators?|viral|youtube|video", "రీల్|ఇన్‌స్టా|ఇన్స్టా|కంటెంట్|వైరల్|యూట్యూబ్|వీడియో"), domains: ["social"] },
  { icon: "pin", words: kw("location|address|nearby|road|junction|near|km|minutes? from", "లొకేషన్|చిరునామా|సమీపం|రోడ్|జంక్షన్|కి.మీ|నిమిషాల") },
  { icon: "document", words: kw("rera|documents?|approved|legal|registration|brochure|paperwork|reports?", "రేరా|డాక్యుమెంట్|అనుమతి|రిజిస్ట్రేషన్|బ్రోషర్|రిపోర్ట్") },
  { icon: "car", words: kw("parking|drive|car|commute", "పార్కింగ్|కారు|ప్రయాణం") },
  { icon: "tree", words: kw("garden|green\\w*|park|trees?|nature", "తోట|పచ్చ|పార్క్|చెట్లు") },
  { icon: "couch", words: kw("sofa|living|interior|furnished", "సోఫా|లివింగ్|ఇంటీరియర్") },
  { icon: "chart", words: kw("growth|roi|returns?|appreciation|%|percent|results?", "వృద్ధి|రాబడి|శాతం|ఫలితాలు|%") },
  { icon: "heart", words: kw("love|dream|family|happy|loved|care", "ప్రేమ|కల|కుటుంబం|సంతోష|ఆనంద") },
  { icon: "star", words: kw("best|premium|luxury|award|top|rated|stars?|expert\\w*", "ఉత్తమ|ప్రీమియం|లగ్జరీ|అవార్డు|నిపుణ") },
  { icon: "clock", words: kw("limited|hurry|today|only|last|deadline|days?|hours?|24", "పరిమిత|త్వరగా|ఈరోజు|చివరి|రోజులు|గంటలు") },
  { icon: "check", words: kw("guarantee|certified|verified|assured|trusted|safe", "హామీ|ధృవీకరిం|నమ్మకమైన|సురక్షిత") },
  { icon: "laptop", words: kw("online|website|app|digital|virtual", "ఆన్‌లైన్|ఆన్లైన్|వెబ్‌సైట్|యాప్|డిజిటల్") },
  { icon: "bag", words: kw("shopping|bag|collection|festival|new arrival|combo", "షాపింగ్|బ్యాగ్|కలెక్షన్|పండుగ"), domains: ["promo"] },
];

const CTA_RE = kw(
  "call|whatsapp|contact|book|visit|dm|enquire|inquire|register|sign up|subscribe|follow|link in bio|order now|shop now|click|download|today|don'?t miss",
  "కాల్|సంప్రదించండి|బుక్|విజిట్|ఫాలో|సబ్‌స్క్రైబ్|సబ్స్క్రైబ్|ఈరోజే|వెంటనే|లింక్|ఆర్డర్|నమోదు",
);
const PATIENT_RE = kw("patients?|treatments?|care|appointments?|check-?ups?|consult\\w*|surgery", "రోగి|పేషెంట్|చికిత్స|అపాయింట్|పరీక్ష|సర్జరీ|కన్సల్ట్");
const OUTDOOR_TYPES = new Set<LocationType>(["building_exterior", "house_exterior", "street", "outdoor"]);

const PRICE_A = /(₹|rs\.?|రూ\.?|\$)\s*[\d.,]+\s*(lakhs?|crores?|cr|k|లక్షల?|కోట్ల?)?/i;
const PRICE_B = /[\d.,]+\s*(lakhs?|crores?|cr|లక్షల?|కోట్ల?)(?![a-z])/i;
const findPrice = (text: string) => (text.match(PRICE_A)?.[0] ?? text.match(PRICE_B)?.[0] ?? "").trim();

/* --------------------------------- wording --------------------------------- */

interface PlanText {
  hook: string; cta: string; scene: (n: number) => string; presenter: string; presenterRole: string; doctor: string; doctorRole: string; patient: string; patientRole: string;
  visualsHook: string; visualsProps: (labels: string[]) => string; visualsDefault: string;
  locHook: string; locCta: string; locCtaHospital: string; locSame: string;
  locNote: Record<LocationType, string>;
  props: Partial<Record<PropIcon, string>>;
  actorHook: string; actorCta: string; actorNormal: string; actorHookDoctor: string; actorPatient: string;
  lightOutdoor: string; lightIndoor: string; lightHospital: string; lightRing: string; lightNight: string;
  editHook: string; editCta: string; editNormal: string; soundHook: string; soundNormal: string; soundHospital: string;
  ctaOverlay: string; summary: (n: number, domain: Domain) => string; domain: Record<Domain, string>;
  why: Record<ShotType, string>; variation: string;
}

const EN: PlanText = {
  hook: "Opening hook", cta: "Call to action", scene: (n) => `Scene ${n}`, presenter: "Presenter", presenterRole: "Host / agent", doctor: "Doctor", doctorRole: "Treating doctor", patient: "Patient", patientRole: "Patient",
  visualsHook: "Presenter facing the camera, strong first frame, headline text on screen.",
  visualsProps: (l) => `Show: ${l.join(", ")}.`,
  visualsDefault: "Presenter or product shown clearly while the line is spoken.",
  locHook: "Clean, well-lit backdrop", locCta: "Sales desk or clean branded backdrop", locCtaHospital: "Reception desk with the hospital logo", locSame: "Same location as the previous scene",
  locNote: {
    studio: "Studio or plain, clean backdrop", office: "Sales office / desk", meeting_room: "Meeting room with a whiteboard", living_room: "Inside the home (living room)", kitchen: "Kitchen", bedroom: "Bedroom",
    building_exterior: "Outside the building / project", house_exterior: "Outside the villa / house", street: "Street / neighbourhood", outdoor: "Outdoor amenities / park", store: "Store / showroom",
    hospital: "Hospital: consulting room, ward or reception",
  },
  props: {
    key: "House keys", money: "Price / money graphic", phone: "Phone", pin: "Map pin", document: "Documents / brochure", car: "Car", tree: "Trees / greenery", couch: "Sofa", chart: "Growth chart", heart: "Heart icon",
    star: "Star badge", clock: "Clock / urgency", check: "Tick mark", laptop: "Laptop", medical: "Hospital cross sign", stethoscope: "Stethoscope", monitor: "Heart monitor", wheelchair: "Wheelchair", ring_light: "Ring light and phone on a tripod", bag: "Shopping bag",
  },
  actorHook: "Look straight into the lens, smile, one clear wave or gesture on the first word.",
  actorCta: "Hold eye contact, point towards the on-screen contact details, finish with a smile.",
  actorNormal: "Speak naturally to camera, use one hand gesture per sentence.",
  actorHookDoctor: "Stand relaxed in a clean white coat, smile warmly, greet the viewer on the first word.",
  actorPatient: "Doctor listens first, then explains with open hands. Patient nods and answers; keep eye contact between them, not at the lens.",
  lightOutdoor: "Natural daylight; shoot in the first or last hour of daylight, keep the sun behind the camera.",
  lightIndoor: "Soft key light at 45 degrees on the face, fill from the opposite side, no mixed colour temperatures.",
  lightHospital: "Soft, even, shadow-free white light (about 5000-5600K). Key at 45 degrees, wide fill opposite, switch off flickering tube lights.",
  lightRing: "Ring light directly behind the lens at eye height, soft back light on the wall behind. Phone on a tripod, no handheld shake.",
  lightNight: "Warm lamps in frame as practical lights, one small LED panel as key light on the face.",
  editHook: "Cut tight on the first breath; add a quick zoom punch on the hook word.",
  editCta: "Hold the final frame 1 second after the last word; end card with logo and contact.",
  editNormal: "Cut on the sentence end; keep it under the scene length; add subtitles in brand font.",
  soundHook: "Upbeat music starts at full level, ducks under speech.", soundNormal: "Music bed under speech at about -18 dB.", soundHospital: "Calm, soft music under speech at about -20 dB; no sudden effects.",
  ctaOverlay: "Call / WhatsApp now",
  summary: (n, d) => `${n} scene${n === 1 ? "" : "s"} planned from the script by the built-in rules (${d === "general" ? "general video" : d === "realestate" ? "real estate" : d} style).`,
  domain: { hospital: "hospital", realestate: "real estate", social: "social media", promo: "promotional", general: "general" },
  why: {
    extreme_wide: "Shows the whole place so the viewer knows where we are.", wide: "Establishes the location and where everyone stands.", full: "Head to toe, so body language and walking are clear.",
    medium: "Waist up: friendly, natural conversation framing.", medium_close: "Chest up: focus on the face and the words.", close_up: "Face fills the frame: strongest emotion and trust.",
    extreme_close_up: "A tiny detail fills the frame for emphasis.", over_shoulder: "Look past one person at the other to show a conversation.", pov: "The viewer sees through the actor's eyes.", insert: "Cutaway to the object being talked about.",
  },
  variation: "Alternative take",
};

const TE: PlanText = {
  hook: "ప్రారంభ హుక్", cta: "కాల్ టు యాక్షన్", scene: (n) => `సీన్ ${n}`, presenter: "ప్రెజెంటర్", presenterRole: "హోస్ట్ / ఏజెంట్", doctor: "డాక్టర్", doctorRole: "చికిత్స చేసే డాక్టర్", patient: "రోగి", patientRole: "రోగి",
  visualsHook: "ప్రెజెంటర్ కెమెరా వైపు చూస్తూ ఉంటారు; మొదటి ఫ్రేమ్ బలంగా ఉండాలి, స్క్రీన్‌పై హెడ్‌లైన్ టెక్స్ట్.",
  visualsProps: (l) => `చూపించాలి: ${l.join(", ")}.`,
  visualsDefault: "డైలాగ్ చెబుతున్నప్పుడు ప్రెజెంటర్ లేదా ప్రొడక్ట్ స్పష్టంగా కనిపించాలి.",
  locHook: "శుభ్రమైన, బాగా వెలుతురు ఉన్న బ్యాక్‌డ్రాప్", locCta: "సేల్స్ డెస్క్ లేదా బ్రాండ్ బ్యాక్‌డ్రాప్", locCtaHospital: "ఆసుపత్రి లోగోతో రిసెప్షన్ డెస్క్", locSame: "ముందు సీన్‌లో ఉన్న లొకేషనే",
  locNote: {
    studio: "స్టూడియో లేదా సాదా శుభ్రమైన బ్యాక్‌డ్రాప్", office: "సేల్స్ ఆఫీస్ / డెస్క్", meeting_room: "వైట్‌బోర్డ్‌తో మీటింగ్ రూమ్", living_room: "ఇంటి లోపల (లివింగ్ రూమ్)", kitchen: "వంటగది", bedroom: "బెడ్‌రూమ్",
    building_exterior: "భవనం / ప్రాజెక్ట్ బయట", house_exterior: "విల్లా / ఇంటి బయట", street: "వీధి / చుట్టుపక్కల ప్రాంతం", outdoor: "బయట సౌకర్యాలు / పార్క్", store: "షాప్ / షోరూమ్",
    hospital: "ఆసుపత్రి: కన్సల్టింగ్ రూమ్, వార్డ్ లేదా రిసెప్షన్",
  },
  props: {
    key: "ఇంటి తాళాలు", money: "ధర / డబ్బు గ్రాఫిక్", phone: "ఫోన్", pin: "మ్యాప్ పిన్", document: "డాక్యుమెంట్లు / బ్రోషర్", car: "కారు", tree: "చెట్లు / పచ్చదనం", couch: "సోఫా", chart: "వృద్ధి చార్ట్", heart: "హార్ట్ ఐకాన్",
    star: "స్టార్ బ్యాడ్జ్", clock: "గడియారం / త్వరపడండి", check: "టిక్ మార్క్", laptop: "ల్యాప్‌టాప్", medical: "ఆసుపత్రి క్రాస్ గుర్తు", stethoscope: "స్టెతస్కోప్", monitor: "హార్ట్ మానిటర్", wheelchair: "వీల్‌చైర్", ring_light: "ట్రైపాడ్‌పై రింగ్ లైట్, ఫోన్", bag: "షాపింగ్ బ్యాగ్",
  },
  actorHook: "నేరుగా లెన్స్ వైపు చూసి నవ్వండి; మొదటి మాటకే ఒక స్పష్టమైన చేయి ఊపు లేదా సైగ చేయండి.",
  actorCta: "కళ్లలోకి చూస్తూ ఉండండి, స్క్రీన్‌పై కాంటాక్ట్ వివరాల వైపు చూపించండి, చిరునవ్వుతో ముగించండి.",
  actorNormal: "కెమెరాతో సహజంగా మాట్లాడండి; ప్రతి వాక్యానికి ఒక చేతి సైగ చేయండి.",
  actorHookDoctor: "శుభ్రమైన తెల్ల కోటులో రిలాక్స్‌గా నిలబడండి, ఆప్యాయంగా నవ్వండి, మొదటి మాటకే చూసేవారికి నమస్కారం చెప్పండి.",
  actorPatient: "డాక్టర్ ముందు వింటారు, తర్వాత చేతులు చాచి వివరిస్తారు. రోగి తల ఊపుతూ సమాధానం చెబుతారు; లెన్స్ వైపు కాకుండా ఇద్దరూ ఒకరినొకరు చూసుకోవాలి.",
  lightOutdoor: "సహజమైన పగటి వెలుతురు; ఉదయం లేదా సాయంత్రం మొదటి/చివరి గంటలో షూట్ చేయండి, సూర్యుడు కెమెరా వెనుక ఉండాలి.",
  lightIndoor: "ముఖంపై 45 డిగ్రీల కోణంలో మృదువైన కీ లైట్, ఎదురు వైపు ఫిల్ లైట్; వేర్వేరు రంగు ఉష్ణోగ్రతల లైట్లు కలపవద్దు.",
  lightHospital: "మృదువైన, సమానమైన, నీడలు లేని తెల్లని వెలుతురు (సుమారు 5000-5600K). 45 డిగ్రీల వద్ద కీ లైట్, ఎదురు వైపు వెడల్పైన ఫిల్; మినుకుమినుకుమనే ట్యూబ్‌లైట్లు ఆపేయండి.",
  lightRing: "లెన్స్ వెనుక కంటి ఎత్తులో రింగ్ లైట్, వెనుక గోడపై మృదువైన బ్యాక్ లైట్. ఫోన్ ట్రైపాడ్‌పై ఉంచండి, చేతిలో వణుకు వద్దు.",
  lightNight: "ఫ్రేమ్‌లో వెచ్చని దీపాలు (ప్రాక్టికల్ లైట్లు), ముఖంపై కీ లైట్‌గా ఒక చిన్న LED ప్యానెల్.",
  editHook: "మొదటి శ్వాసకే గట్టిగా కట్ చేయండి; హుక్ పదం దగ్గర వేగంగా జూమ్ పంచ్ ఇవ్వండి.",
  editCta: "చివరి మాట తర్వాత ఫైనల్ ఫ్రేమ్‌ను 1 సెకను ఉంచండి; లోగో, కాంటాక్ట్‌తో ఎండ్ కార్డ్.",
  editNormal: "వాక్యం ముగిసే చోట కట్ చేయండి; సీన్ నిడివి లోపే ఉంచండి; బ్రాండ్ ఫాంట్‌లో సబ్‌టైటిల్స్ జోడించండి.",
  soundHook: "ఉత్సాహభరిత సంగీతం పూర్తి స్థాయిలో మొదలై, మాట వచ్చినప్పుడు తగ్గుతుంది.", soundNormal: "మాట కింద సుమారు -18 dB వద్ద సంగీతం.", soundHospital: "మాట కింద సుమారు -20 dB వద్ద ప్రశాంతమైన సంగీతం; ఆకస్మిక శబ్దాలు వద్దు.",
  ctaOverlay: "ఇప్పుడే కాల్ / వాట్సాప్ చేయండి",
  summary: (n, d) => `స్క్రిప్ట్ నుంచి ${n} సీన్లు ప్లాన్ చేయబడ్డాయి (${d === "general" ? "సాధారణ వీడియో" : d === "realestate" ? "రియల్ ఎస్టేట్" : d === "hospital" ? "ఆసుపత్రి" : d === "social" ? "సోషల్ మీడియా" : "ప్రమోషనల్"} శైలి, అంతర్నిర్మిత నియమాలతో).`,
  domain: { hospital: "ఆసుపత్రి", realestate: "రియల్ ఎస్టేట్", social: "సోషల్ మీడియా", promo: "ప్రమోషనల్", general: "సాధారణ" },
  why: {
    extreme_wide: "మొత్తం ప్రదేశం కనిపిస్తుంది, ఎక్కడ ఉన్నామో చూసేవారికి తెలుస్తుంది.", wide: "లొకేషన్‌ను, ఎవరు ఎక్కడ ఉన్నారో చూపిస్తుంది.", full: "తల నుంచి కాళ్ల వరకు; బాడీ లాంగ్వేజ్, నడక స్పష్టంగా కనిపిస్తాయి.",
    medium: "నడుము పై భాగం: స్నేహపూర్వకమైన, సహజమైన సంభాషణ ఫ్రేమ్.", medium_close: "ఛాతీ పై భాగం: ముఖం, మాటలపై దృష్టి.", close_up: "ముఖం ఫ్రేమ్ నిండా: బలమైన భావోద్వేగం, నమ్మకం.",
    extreme_close_up: "చిన్న వివరం ఫ్రేమ్ నిండుగా, ప్రాధాన్యత కోసం.", over_shoulder: "ఒకరి భుజం మీదుగా మరొకరిని చూపిస్తూ సంభాషణ చూపిస్తుంది.", pov: "నటుడి కళ్లతో చూసేవారు చూస్తారు.", insert: "మాట్లాడుతున్న వస్తువుకు కటవే.",
  },
  variation: "మరో రకం టేక్",
};

const TEXT: Record<GuideLang, PlanText> = { en: EN, te: TE };
export const planText = (lang: GuideLang) => TEXT[lang];

/* ---------------------------------- planner --------------------------------- */

export function basicAnalysis(input: { script: string; durationSec: number | null; aspect: GuideAspect; language: string; title?: string }): Guide {
  const lang = scriptLang(input.script, input.language);
  const T = TEXT[lang];
  const domain = detectDomain(input.script);
  let beats = splitBeats(input.script);
  if (!beats.length) beats = [input.script.trim().slice(0, 300) || "Scene"];
  // Keep scenes between 3 and 12 seconds: merge the shortest neighbours if there are too many.
  const target = input.durationSec;
  const maxScenes = target ? Math.max(2, Math.min(24, Math.round(target / 3.2))) : 24;
  while (beats.length > maxScenes) {
    let best = 0;
    let bestLen = Infinity;
    for (let i = 0; i < beats.length - 1; i++) {
      const l = wordCount(beats[i]!) + wordCount(beats[i + 1]!);
      if (l < bestLen) {
        bestLen = l;
        best = i;
      }
    }
    beats.splice(best, 2, `${beats[best]} ${beats[best + 1]}`);
  }

  const n = beats.length;
  const shots: ShotType[] = ["medium_close", "wide", "medium", "close_up", "full", "medium", "over_shoulder", "insert"];
  const moves: CameraMove[] = ["push_in", "pan_right", "static", "push_in", "track_left", "pull_out", "static", "pan_left"];
  const positions: CameraPosition[] = ["front", "front_left", "front_right", "front", "side_left", "front_right", "behind", "front_left"];
  const trans: TransitionType[] = ["cut", "fade", "slide_left", "cut", "dissolve", "wipe_right", "zoom", "fade"];
  let prevLoc: LocationType = domain === "hospital" ? "hospital" : "studio";
  const scenes: GuideScene[] = beats.map((text, i) => {
    const isFirst = i === 0;
    const isLast = i === n - 1;
    const isCta = isLast && (CTA_RE.test(text) || n > 1);
    const rule = LOCATION_RULES.find((k) => k.words.test(text));
    const clinical = domain === "hospital" && (HOSPITAL_ROOM.test(text) || !rule);
    let locationType: LocationType;
    let locLabel: string;
    if (domain === "hospital" && !isCta && clinical) {
      locationType = "hospital";
      locLabel = isFirst ? T.locNote.hospital : T.locNote.hospital;
    } else if (isCta) {
      locationType = domain === "hospital" ? "hospital" : domain === "social" ? "studio" : "office";
      locLabel = domain === "hospital" ? T.locCtaHospital : T.locCta;
    } else if (rule) {
      locationType = rule.type;
      locLabel = T.locNote[rule.type];
    } else if (isFirst) {
      locationType = domain === "social" ? "studio" : "studio";
      locLabel = T.locHook;
    } else {
      locationType = prevLoc;
      locLabel = T.locSame;
    }
    prevLoc = locationType;
    const outdoor = OUTDOOR_TYPES.has(locationType);
    const props = PROP_RULES.filter((p) => (!p.domains || p.domains.includes(domain)) && p.words.test(text)).slice(0, 3);
    const label = (icon: PropIcon) => T.props[icon] ?? icon;
    const k = isFirst ? 0 : isCta ? 3 : (i % (shots.length - 1)) + 1;
    const dur = Math.max(isFirst ? 3 : 3.5, Math.min(14, speechSeconds(text) + 0.8));
    const doctorDomain = domain === "hospital";
    const outfit: CharOutfit = doctorDomain ? "doctor" : "casual";
    const withPatient = doctorDomain && !isFirst && !isCta && PATIENT_RE.test(text);
    const social = domain === "social";
    const lead = {
      id: "c1", name: doctorDomain ? T.doctor : T.presenter, role: doctorDomain ? T.doctorRole : T.presenterRole, outfit,
      x: withPatient ? 0.36 : outdoor ? 0.3 : 0.5, y: 0.78, facing: (withPatient ? "right" : "camera") as "right" | "camera",
      action: (withPatient ? "present" : isFirst ? "wave" : isCta ? "point" : social && i % 2 === 1 ? "hold_phone" : i % 3 === 0 ? "present" : "talk") as "present" | "wave" | "point" | "hold_phone" | "talk",
      toX: !isFirst && !isCta && !withPatient && (outdoor || locationType.endsWith("exterior")) ? 0.62 : null, toY: null, look: 0,
    };
    const characters = withPatient ? [lead, { id: "c2", name: T.patient, role: T.patientRole, outfit: "patient" as const, x: 0.66, y: 0.8, facing: "left" as const, action: "stand" as const, toX: null, toY: null, look: 3 }] : [lead];
    const propIcons = props.map((p, j) => ({ icon: p.icon, label: label(p.icon), x: (withPatient ? 0.82 : 0.72) + (j % 2) * 0.1, y: 0.62 + (j > 1 ? 0.12 : 0), size: 1 }));
    const shot: ShotType = withPatient ? "over_shoulder" : shots[k]!;
    const lighting = doctorDomain ? T.lightHospital : outdoor ? T.lightOutdoor : social && (shot === "close_up" || shot === "medium_close") ? T.lightRing : T.lightIndoor;
    const price = findPrice(text);
    return guideSceneSchema.parse({
      id: newSceneId(),
      title: isFirst ? T.hook : isCta ? T.cta : T.scene(i + 1),
      role: isFirst ? "hook" : isCta ? "cta" : "scene",
      durationSec: dur,
      dialogue: text,
      voice: isFirst || isCta ? "on_camera" : "voiceover",
      visuals: isFirst ? T.visualsHook : props.length ? T.visualsProps(props.map((p) => label(p.icon))) : T.visualsDefault,
      location: locLabel,
      locationType,
      timeOfDay: outdoor ? "day" : "indoor",
      props: props.map((p) => label(p.icon)),
      characters,
      propIcons,
      camera: {
        shot, angle: i % 5 === 3 ? "low" : "eye_level", move: isFirst ? "push_in" : withPatient ? "static" : moves[k]!, position: withPatient ? "front_right" : positions[k]!, focusX: null, focusY: null,
        lens: shot === "wide" ? "24mm" : shot === "close_up" || shot === "medium_close" ? "50mm" : "35mm", notes: T.why[shot], distanceM: null, heightM: null,
      },
      actorActions: withPatient ? T.actorPatient : isFirst ? (doctorDomain ? T.actorHookDoctor : T.actorHook) : isCta ? T.actorCta : T.actorNormal,
      lighting,
      overlays: [
        ...(isFirst ? [{ text: text.length > 60 ? text.slice(0, 57).replace(/\s+\S*$/, "") + "..." : text, style: "title" as const, position: "top" as const, at: 0.3, dur: Math.min(3, dur - 0.5) }] : []),
        ...(price ? [{ text: price, style: "price" as const, position: "center" as const, at: 0.8, dur: Math.max(1.5, dur - 1.5) }] : []),
        ...(isCta ? [{ text: T.ctaOverlay, style: "cta" as const, position: "bottom" as const, at: 0.6, dur: Math.max(1.5, dur - 1) }] : []),
      ].filter((o) => o.text),
      transition: { type: isLast ? "cut" : trans[k]!, durationSec: 0.5 },
      editing: isFirst ? T.editHook : isCta ? T.editCta : T.editNormal,
      sound: isFirst ? T.soundHook : doctorDomain ? T.soundHospital : T.soundNormal,
    });
  });
  const g = guideSchema.parse({
    title: input.title || scenes[0]!.dialogue.slice(0, 60),
    aspect: input.aspect,
    language: input.language,
    summary: T.summary(n, domain),
    source: { mode: "basic", provider: "Built-in rules" },
    scenes,
  });
  return normalizeGuide(g, { targetSec: input.durationSec });
}

/* --------------------------- free scene regeneration -------------------------- */

const cycle = <T,>(list: readonly T[], cur: T, skip: T[] = []): T => {
  const start = list.indexOf(cur);
  for (let step = 1; step <= list.length; step++) {
    const c = list[(start + step) % list.length]!;
    if (!skip.includes(c)) return c;
  }
  return cur;
};

const VARIATION_SHOTS: ShotType[] = ["wide", "medium", "medium_close", "full", "close_up", "over_shoulder", "insert"];
const VARIATION_MOVES: CameraMove[] = ["push_in", "pan_right", "track_left", "pull_out", "static", "pan_left", "orbit", "tilt_up", "follow"];

/**
 * Re-plans one scene's shooting set-up without any AI: a different shot size, camera
 * position and movement than before (and than its neighbours), or exactly what the
 * instruction asks for when it names a shot, angle, movement or time of day.
 */
export function basicRegenerateScene(guide: Guide, index: number, instruction: string): GuideScene {
  const s = guide.scenes[index];
  if (!s) throw new Error("No such scene");
  const lang = guideLang0(guide);
  const T = TEXT[lang];
  const ins = instruction.toLowerCase();
  const prev = guide.scenes[index - 1]?.camera;
  const next = guide.scenes[index + 1]?.camera;
  const avoidShots = [s.camera.shot, prev?.shot, next?.shot].filter(Boolean) as ShotType[];
  const cam = { ...s.camera, distanceM: null as number | null, heightM: null as number | null };
  cam.shot = cycle(VARIATION_SHOTS, s.camera.shot, avoidShots);
  cam.move = cycle(VARIATION_MOVES, s.camera.move, [s.camera.move, ...(prev ? [prev.move] : [])]);
  cam.position = cycle(CAMERA_POSITIONS, s.camera.position, [s.camera.position]);
  cam.angle = s.camera.angle === "eye_level" && index % 2 === 0 ? "low" : "eye_level";
  let timeOfDay = s.timeOfDay;
  let characters = s.characters;
  const has = (...w: string[]) => w.some((x) => ins.includes(x));
  if (has("aerial", "drone", "overhead", "top view", "bird", "డ్రోన్", "పై నుంచి")) { cam.shot = "extreme_wide"; cam.angle = "overhead"; cam.move = "crane_up"; }
  if (has("extreme close", "macro", "detail")) cam.shot = "extreme_close_up";
  else if (has("close", "క్లోజ్")) cam.shot = "close_up";
  if (has("wide", "వైడ్")) cam.shot = "wide";
  if (has("medium shot")) cam.shot = "medium";
  if (has("static", "still", "tripod", "స్థిర")) cam.move = "static";
  if (has("handheld", "హ్యాండ్‌హెల్డ్")) cam.move = "handheld";
  if (has("follow", "track", "అనుసరించ")) cam.move = "follow";
  if (has("orbit", "around")) cam.move = "orbit";
  if (has("low angle", "from below")) cam.angle = "low";
  if (has("high angle", "from above")) cam.angle = "high";
  if (has("night", "రాత్రి")) timeOfDay = "night";
  if (has("sunset", "golden", "sunrise", "సాయంత్రం", "సూర్యాస్తమయ")) timeOfDay = "golden_hour";
  if (has("walk", "నడ")) characters = characters.map((c, i) => (i === 0 ? { ...c, action: "walk" as const, toX: c.x < 0.5 ? 0.72 : 0.28, toY: c.y } : c));
  if (!SHOT_TYPES.includes(cam.shot) || !CAMERA_MOVES.includes(cam.move)) cam.shot = "medium";
  cam.notes = `${T.variation}: ${T.why[cam.shot]}`;
  cam.lens = "";
  return guideSceneSchema.parse({ ...s, camera: cam, timeOfDay, characters, lights: [], transition: index === guide.scenes.length - 1 ? { type: "cut", durationSec: 0 } : s.transition });
}

function guideLang0(g: Guide): GuideLang {
  return g.language === "te" || (g.language === "auto" && /[\u0C00-\u0C7F]/.test(g.scenes[0]?.dialogue ?? "")) ? "te" : "en";
}
