/** The four sample scripts. Tabs are always named in English; the script text follows the selected language. */
export const SAMPLE_SCRIPTS = [
  {
    label: "Real estate",
    en: `Looking for your dream home in Ongole? Meet Sri Sai Residency, a premium gated community just five minutes from the highway.

Choose from spacious 2 and 3 BHK flats starting at ₹45 lakh, with a clubhouse, swimming pool and landscaped gardens for the whole family.

Every flat is RERA approved, and bank loans are available from all major banks, so your paperwork is simple and safe.

Hurry, only 12 flats are left! Call or WhatsApp us today to book your free site visit.`,
    te: `మీ కలల ఇల్లు ఒంగోలులో వెతుకుతున్నారా? శ్రీ సాయి రెసిడెన్సీ, హైవేకు కేవలం ఐదు నిమిషాల దూరంలో ఉన్న ప్రీమియం గేటెడ్ కమ్యూనిటీ.

2 మరియు 3 BHK ఫ్లాట్లు ₹45 లక్షల నుంచి, క్లబ్‌హౌస్, స్విమ్మింగ్ పూల్, పచ్చని తోటలతో మీ కుటుంబానికి అన్ని సౌకర్యాలు.

అన్ని ఫ్లాట్లకు రేరా అనుమతి ఉంది, అన్ని ప్రధాన బ్యాంకుల నుంచి రుణాలు లభిస్తాయి.

త్వరపడండి, కేవలం 12 ఫ్లాట్లు మాత్రమే మిగిలాయి! ఈరోజే కాల్ చేసి ఉచిత సైట్ విజిట్ బుక్ చేసుకోండి.`,
  },
  {
    label: "Hospital",
    en: `Chest pain should never wait. At Sunrise Heart Hospital, our cardiologists are available twenty four hours a day.

Our doctors listen to every patient, explain the treatment in simple words and plan the care with the family.

Modern ICU, advanced heart scans and a dedicated emergency team mean you get help within minutes.

Book your health check-up today. Call our helpline and take care of your heart.`,
    te: `ఛాతీ నొప్పిని ఎప్పుడూ ఆలస్యం చేయకండి. సన్‌రైజ్ హార్ట్ హాస్పిటల్‌లో మా డాక్టర్లు ఇరవై నాలుగు గంటలూ అందుబాటులో ఉంటారు.

ప్రతి రోగి మాటను శ్రద్ధగా విని, చికిత్సను సులభమైన మాటల్లో వివరిస్తారు.

ఆధునిక ఐసీయూ, గుండె స్కాన్లు, ఎమర్జెన్సీ బృందం మీకు నిమిషాల్లో సహాయం అందిస్తాయి.

ఈరోజే మీ ఆరోగ్య పరీక్షకు అపాయింట్‌మెంట్ బుక్ చేసుకోండి. మా హెల్ప్‌లైన్‌కు కాల్ చేయండి.`,
  },
  {
    label: "Promotional",
    en: `Festival season is here, and our biggest sale is live!

Get up to 50 percent off on the new collection, with free delivery on every order.

Visit our store this week and pick your favourites before the offer ends.

Shop now and make this festival special!`,
    te: `పండుగ సీజన్ వచ్చేసింది, మా అతిపెద్ద సేల్ ఇప్పుడు మొదలైంది!

కొత్త కలెక్షన్‌పై 50 శాతం వరకు తగ్గింపు, ప్రతి ఆర్డర్‌కు ఉచిత డెలివరీ.

ఆఫర్ ముగిసేలోపు ఈ వారమే మా స్టోర్‌కు వచ్చి మీకు నచ్చినవి ఎంచుకోండి.

ఇప్పుడే షాపింగ్ చేసి ఈ పండుగను ప్రత్యేకంగా మార్చుకోండి!`,
  },
  {
    label: "Social media",
    en: `Scene 1: Tired of posting every day and getting no results?
VO: Most small businesses waste hours on social media every week.
Scene 2: Our Instagram package gives you 30 reels a month, designed, written and scheduled for you, starting at $199.
Scene 3: Book a free strategy call today and see the difference. Link in bio!`,
    te: `Scene 1: ప్రతిరోజూ పోస్ట్ చేస్తున్నా ఫలితం రావడం లేదా?
VO: చాలా చిన్న వ్యాపారాలు ప్రతి వారం సోషల్ మీడియాలో గంటల తరబడి సమయం వృథా చేస్తాయి.
Scene 2: మా ఇన్‌స్టాగ్రామ్ ప్యాకేజీలో నెలకు 30 రీల్స్ డిజైన్ చేసి, రాసి, షెడ్యూల్ చేసి ఇస్తాం, కేవలం $199 నుంచి.
Scene 3: ఈరోజే ఉచిత స్ట్రాటజీ కాల్ బుక్ చేసుకోండి, తేడా మీరే చూడండి. లింక్ బయోలో ఉంది!`,
  },
] as const;

export type SampleScript = (typeof SAMPLE_SCRIPTS)[number];

/** Telugu text when Telugu is selected, English for every other choice. */
export const sampleText = (s: SampleScript, language: string): string => (language === "te" ? s.te : s.en);

/** The sample whose text (in either language) is exactly what is in the box, if any. */
export const sampleMatching = (script: string): SampleScript | undefined => SAMPLE_SCRIPTS.find((s) => s.en === script || s.te === script);
