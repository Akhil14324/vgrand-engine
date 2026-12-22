import {
  ACTION_LABEL, ANGLE_LABEL, LOCATION_LABEL, MOVE_LABEL, POSITION_LABEL, SHOT_LABEL, TRANSITION_LABEL,
  type CameraAngle, type CameraMove, type CameraPosition, type CharAction, type LightType, type LocationType, type ShotType, type TransitionType,
} from "./shooting-guide";

/**
 * Languages the guide's own instructions are written in by the built-in planner,
 * the labels, the PDF and the director view. English and Telugu are complete; for
 * any other script language the AI planner writes the text and the fixed labels
 * stay in English.
 */
export type GuideLang = "en" | "te";

const TELUGU = /[\u0C00-\u0C7F]/g;
const LETTERS = /[\p{L}]/gu;

/** Share of the letters in `text` that are Telugu (0..1). */
export function teluguShare(text: string): number {
  const letters = text.match(LETTERS)?.length ?? 0;
  if (!letters) return 0;
  return (text.match(TELUGU)?.length ?? 0) / letters;
}

/** Which label language a guide uses: the chosen language, or the script's own when set to automatic. */
export function guideLang(g: { language: string; scenes: { dialogue: string }[] }): GuideLang {
  if (g.language === "te") return "te";
  if (g.language !== "auto" && g.language !== "") return "en";
  return teluguShare(g.scenes.map((s) => s.dialogue).join(" ")) > 0.3 ? "te" : "en";
}

export function scriptLang(script: string, chosen: string): GuideLang {
  if (chosen === "te") return "te";
  if (chosen !== "auto" && chosen !== "") return "en";
  return teluguShare(script) > 0.3 ? "te" : "en";
}

export interface GuideLabels {
  shot: Record<ShotType, string>;
  angle: Record<CameraAngle, string>;
  move: Record<CameraMove, string>;
  position: Record<CameraPosition, string>;
  transition: Record<TransitionType, string>;
  action: Record<CharAction, string>;
  location: Record<LocationType, string>;
  light: Record<LightType, string>;
  ui: {
    scene: string; hook: string; cta: string; dialogue: string; dialogueOnCamera: string; voiceover: string; spoken: string; camera: string; why: string; actors: string; actorActions: string;
    location: string; lighting: string; props: string; textOnScreen: string; visuals: string; editing: string; sound: string; transition: string; distance: string; height: string; lights: string;
    timing: string; shotList: string; directorView: string; cameraPreview: string; planView: string; sideView: string; subject: string; lens: string; metre: string; speaks: string; scenes: string;
    shootingGuide: string; transitionToNext: string; audience: string; fieldOfView: string; cameraPath: string; walkPath: string; setup: string; sunLight: string;
  };
}

const EN: GuideLabels = {
  shot: SHOT_LABEL, angle: ANGLE_LABEL, move: MOVE_LABEL, position: POSITION_LABEL, transition: TRANSITION_LABEL, action: ACTION_LABEL, location: LOCATION_LABEL,
  light: { key: "Key light", fill: "Fill light", back: "Back light", sun: "Sunlight", reflector: "Reflector", practical: "Practical lamp", ring: "Ring light" },
  ui: {
    scene: "Scene", hook: "Opening hook", cta: "Call to action", dialogue: "Dialogue", dialogueOnCamera: "Dialogue (on camera)", voiceover: "Voiceover", spoken: "Spoken", camera: "Camera", why: "Why",
    actors: "Actors", actorActions: "Actor actions", location: "Location", lighting: "Lighting", props: "Props", textOnScreen: "Text on screen", visuals: "Visuals", editing: "Editing", sound: "Sound",
    transition: "Transition", distance: "Camera distance", height: "Camera height", lights: "Light placement", timing: "Timing", shotList: "Shot list", directorView: "DIRECTOR VIEW", cameraPreview: "CAMERA PREVIEW",
    planView: "TOP VIEW", sideView: "SIDE VIEW", subject: "Subject", lens: "Lens", metre: "m", speaks: "Speech", scenes: "scenes", shootingGuide: "Shooting guide", transitionToNext: "Transition to next scene",
    audience: "CAMERA SIDE", fieldOfView: "Field of view", cameraPath: "Camera path", walkPath: "Actor walks", setup: "Set-up", sunLight: "Sun",
  },
};

const TE: GuideLabels = {
  shot: {
    extreme_wide: "అతి విస్తృత షాట్", wide: "వైడ్ షాట్", full: "ఫుల్ షాట్", medium: "మీడియం షాట్", medium_close: "మీడియం క్లోజప్", close_up: "క్లోజప్", extreme_close_up: "ఎక్స్‌ట్రీమ్ క్లోజప్",
    over_shoulder: "ఓవర్-ది-షోల్డర్", pov: "POV (వారి కంటి చూపు)", insert: "ఇన్సర్ట్ / కటవే",
  },
  angle: { eye_level: "కంటి స్థాయి", low: "లో యాంగిల్ (కింది నుంచి)", high: "హై యాంగిల్ (పై నుంచి)", overhead: "ఓవర్‌హెడ్ (నేరుగా పైనుంచి)", dutch: "డచ్ టిల్ట్ (వాలు)" },
  move: {
    static: "స్థిరంగా (ట్రైపాడ్)", push_in: "ముందుకు (పుష్ ఇన్)", pull_out: "వెనక్కి (పుల్ అవుట్)", pan_left: "ఎడమకు పాన్", pan_right: "కుడికి పాన్", tilt_up: "పైకి టిల్ట్", tilt_down: "కిందికి టిల్ట్",
    track_left: "ఎడమకు ట్రాక్", track_right: "కుడికి ట్రాక్", follow: "నటుడిని అనుసరించు", handheld: "హ్యాండ్‌హెల్డ్", orbit: "చుట్టూ తిరుగు (ఆర్బిట్)", crane_up: "క్రేన్ పైకి", whip_pan: "విప్ పాన్ (వేగంగా)",
  },
  position: { front: "ముందు", front_left: "ముందు-ఎడమ", front_right: "ముందు-కుడి", side_left: "ఎడమ వైపు", side_right: "కుడి వైపు", behind: "వెనుక" },
  transition: { cut: "కట్", fade: "ఫేడ్", dissolve: "డిసాల్వ్", wipe_left: "ఎడమకు వైప్", wipe_right: "కుడికి వైప్", slide_left: "ఎడమకు స్లైడ్", slide_right: "కుడికి స్లైడ్", zoom: "జూమ్", whip: "విప్" },
  action: {
    stand: "నిలబడతారు", talk: "కెమెరాతో మాట్లాడతారు", walk: "నడుస్తారు", point: "చూపిస్తారు", wave: "చేయి ఊపుతారు", present: "చేతులు చాచి వివరిస్తారు", hold_phone: "ఫోన్ పట్టుకుంటారు", sit: "కూర్చుంటారు",
    celebrate: "సంబరం చేసుకుంటారు", think: "ఆలోచిస్తారు", look_around: "చుట్టూ చూస్తారు",
  },
  location: {
    studio: "స్టూడియో / సాదా బ్యాక్‌డ్రాప్", office: "ఆఫీస్", meeting_room: "మీటింగ్ రూమ్", living_room: "లివింగ్ రూమ్", kitchen: "వంటగది", bedroom: "బెడ్‌రూమ్", building_exterior: "భవనం బయట",
    house_exterior: "ఇల్లు / విల్లా బయట", street: "వీధి", outdoor: "బయట / పార్క్", store: "షాప్ / షోరూమ్", hospital: "ఆసుపత్రి / క్లినిక్",
  },
  light: { key: "కీ లైట్ (ప్రధాన)", fill: "ఫిల్ లైట్", back: "బ్యాక్ లైట్", sun: "సూర్యకాంతి", reflector: "రిఫ్లెక్టర్", practical: "ప్రాక్టికల్ లైట్ (దీపం)", ring: "రింగ్ లైట్" },
  ui: {
    scene: "సీన్", hook: "ప్రారంభ హుక్", cta: "కాల్ టు యాక్షన్", dialogue: "సంభాషణ", dialogueOnCamera: "సంభాషణ (కెమెరా ముందు)", voiceover: "వాయిస్‌ఓవర్", spoken: "మాటలు", camera: "కెమెరా", why: "ఎందుకు",
    actors: "నటులు", actorActions: "నటుల చర్యలు", location: "లొకేషన్", lighting: "లైటింగ్", props: "ప్రాప్స్", textOnScreen: "స్క్రీన్‌పై టెక్స్ట్", visuals: "విజువల్స్", editing: "ఎడిటింగ్", sound: "సౌండ్",
    transition: "ట్రాన్సిషన్", distance: "కెమెరా దూరం", height: "కెమెరా ఎత్తు", lights: "లైట్ల అమరిక", timing: "టైమింగ్", shotList: "షాట్ లిస్ట్", directorView: "డైరెక్టర్ వ్యూ", cameraPreview: "కెమెరా ప్రివ్యూ",
    planView: "పై నుంచి చూపు", sideView: "పక్క నుంచి చూపు", subject: "సబ్జెక్ట్", lens: "లెన్స్", metre: "మీ.", speaks: "మాట", scenes: "సీన్లు", shootingGuide: "షూటింగ్ గైడ్", transitionToNext: "తర్వాతి సీన్‌కు ట్రాన్సిషన్",
    audience: "కెమెరా వైపు", fieldOfView: "ఫీల్డ్ ఆఫ్ వ్యూ", cameraPath: "కెమెరా కదలిక", walkPath: "నటుడి నడక", setup: "సెటప్", sunLight: "సూర్యుడు",
  },
};

export const labelsFor = (lang: GuideLang): GuideLabels => (lang === "te" ? TE : EN);
