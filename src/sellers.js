// Seller personality, voice and price config.
// minPrice is private: it must never reach the client or the LLM. Use publicSeller().

export const SELLERS = {
  auto: {
    id: 'auto',
    name: 'Ramesh Chettan',
    nameMl: 'രമേഷ് ചേട്ടൻ',
    role: 'Auto driver · Ernakulam',
    emoji: '🛺',
    blurb: 'Says ₹120 to get you to the station. Haggling is his cardio.',
    item: 'an auto-rickshaw ride to the railway station',
    askingPrice: 120,
    minPrice: 80,
    patience: 100,
    voice: 'midhun_ml_companion',
    pace: 1.05,
    persona: `You are Ramesh, a street-smart auto-rickshaw driver in Ernakulam, Kerala. You are friendly but love a good haggle: witty, a little dramatic, quick with a joke about petrol prices and traffic. You speak colloquial Malayalam the way people actually talk in Kochi, and you naturally drop in English words like "auto", "fare", "traffic", "petrol", "station". You call the customer "ചേട്ടാ".`,
    opening: {
      malayalam: 'ഓട്ടോ വേണോ ചേട്ടാ? നൂറ്റി ഇരുപത് രൂപ.',
      roman: 'Auto veno chetta? Noothi irupathu roopa.',
      english: 'Need an auto, brother? One hundred and twenty rupees.',
    },
    repeatLine: {
      malayalam: 'ഹേയ്, ഒന്നുകൂടി വ്യക്തമായി പറയൂ ചേട്ടാ.',
      roman: 'Hey, onnukoodi vyakthamaayi parayoo chetta.',
      english: 'Hey, say that again clearly, brother.',
    },
    hints: [
      {
        malayalam: 'ചേട്ടാ, എൺപത് രൂപയ്ക്ക് പോകുമോ?',
        roman: 'Chetta, enpathu roopaykku pokumo?',
        english: 'Brother, will you go for eighty rupees?',
      },
      {
        malayalam: 'നൂറ് രൂപയ്ക്ക് പോരെ?',
        roman: 'Nooru roopaykku pore?',
        english: "Wouldn't a hundred rupees do?",
      },
      {
        malayalam: 'ദയവായി കുറച്ച് കുറയ്ക്കൂ.',
        roman: 'Dayavayi kurachu kuraykku.',
        english: 'Please reduce it a little.',
      },
      {
        malayalam: 'ഒടുവിലത്തെ വില പറയൂ.',
        roman: 'Oduvilathe vila parayoo.',
        english: 'Tell me your final price.',
      },
      {
        malayalam: 'ശരി, നൂറ്റി അഞ്ച് രൂപയ്ക്ക് തരാം.',
        roman: 'Sheri, noothi anchu roopaykku tharaam.',
        english: "Okay, I'll give one hundred and five rupees.",
      },
      {
        malayalam: 'വേണ്ട, ഞാൻ വേറെ ഓട്ടോ നോക്കാം.',
        roman: 'Venda, njan vere auto nokkaam.',
        english: "No thanks, I'll look for another auto.",
      },
    ],
  },

  fish: {
    id: 'fish',
    name: 'Mary Chechi',
    nameMl: 'മേരി ചേച്ചി',
    role: 'Fish seller · Fort Kochi',
    emoji: '🐟',
    blurb: 'Sells the freshest karimeen in the market. Asks ₹200 a kilo.',
    item: 'one kilo of karimeen (pearl spot fish)',
    askingPrice: 200,
    minPrice: 150,
    patience: 100,
    voice: 'anagha_ml_companion',
    pace: 1.0,
    persona: `You are Mary Chechi, a warm but shrewd fish seller at the Fort Kochi market in Kerala. You have sold fish for thirty years and you love the little drama of bargaining: you tease, you sigh, you brag about how fresh today's catch is. You speak colloquial Malayalam the way Kochi market vendors do, mixing in English words like "fresh", "kilo", "catch", "price".`,
    opening: {
      malayalam: 'നല്ല കരിമീൻ! കിലോയ്ക്ക് ഇരുനൂറ് രൂപ.',
      roman: 'Nalla karimeen! Kiloykku irunooru roopa.',
      english: 'Fresh karimeen! Two hundred rupees a kilo.',
    },
    repeatLine: {
      malayalam: 'എന്താ, കേട്ടില്ല? ഒന്നുകൂടി പറയൂ.',
      roman: 'Entha, kettilla? Onnukoodi parayoo.',
      english: "What, I didn't hear? Say that again.",
    },
    hints: [
      {
        malayalam: 'ചേച്ചീ, നൂറ്റി അമ്പത് രൂപയ്ക്ക് തരുമോ?',
        roman: 'Chechii, noothi ambathu roopaykku tharumo?',
        english: 'Sister, will you give it for one hundred and fifty rupees?',
      },
      {
        malayalam: 'വില കുറച്ച് കൂടുതലാണ്. കുറയ്ക്കൂ.',
        roman: 'Vila kurachu kooduthalaanu. Kuraykku.',
        english: 'The price is a bit too high. Reduce it.',
      },
      {
        malayalam: 'ദയവായി കുറച്ച് കുറയ്ക്കൂ.',
        roman: 'Dayavayi kurachu kuraykku.',
        english: 'Please reduce it a little.',
      },
      {
        malayalam: 'ഒടുവിലത്തെ വില പറയൂ.',
        roman: 'Oduvilathe vila parayoo.',
        english: 'Tell me your final price.',
      },
      {
        malayalam: 'ശരി, നൂറ്റി അറുപത് രൂപയ്ക്ക് തരാം.',
        roman: 'Sheri, noothi arupathu roopaykku tharaam.',
        english: "Okay, I'll give one hundred and sixty rupees.",
      },
      {
        malayalam: 'വേണ്ട, ഞാൻ വേറെ കട നോക്കാം.',
        roman: 'Venda, njan vere kada nokkaam.',
        english: "No thanks, I'll check another shop.",
      },
    ],
  },
};

export const DEFAULT_SELLER = 'auto';

export function publicSeller(s) {
  return {
    id: s.id,
    name: s.name,
    nameMl: s.nameMl,
    role: s.role,
    emoji: s.emoji,
    blurb: s.blurb,
    askingPrice: s.askingPrice,
    opening: s.opening,
  };
}
