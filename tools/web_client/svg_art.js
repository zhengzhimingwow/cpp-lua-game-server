// 与战斗站位一致，左侧冰蓝阿马杜、右侧薄荷绿镜像。
export function tuantuanPortrait(rival = false) {
  const src = rival ? "./tuantuan/rival.png" : "./tuantuan/portrait.png";
  return `<img class="tuantuan-img" src="${src}" alt="小象团团" />`;
}

export function weaponSVG(id) {
  const s = 'stroke="#4a3228" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"';
  switch (Number(id)) {
    case 1001:
      return `<svg viewBox="0 0 64 64">
        <rect x="24" y="5" width="16" height="53" rx="6" fill="#fff8dc" ${s}/>
        <rect x="24" y="5" width="5" height="53" rx="3" fill="#ebd9a7"/>
        <ellipse cx="32" cy="8" rx="7.5" ry="3.2" fill="#f1faee" ${s}/>
        <rect x="27" y="16" width="10" height="5" fill="#ef476f"/>
        <line x1="27" y1="26" x2="37" y2="26" stroke="#3d5a80" stroke-width="2.4"/>
        <line x1="27" y1="32" x2="36" y2="32" stroke="#3d5a80" stroke-width="2.4"/>
        <line x1="27" y1="38" x2="35" y2="38" stroke="#3d5a80" stroke-width="2.4"/>
      </svg>`;
    case 1002:
      return `<svg viewBox="0 0 64 64">
        <rect x="28" y="30" width="8" height="28" rx="3" fill="#adb5bd" ${s}/>
        <path d="M10,24 Q28,10 54,19 Q56,31 38,33 L18,33 Q8,32 10,24 Z" fill="#ffb703" ${s}/>
        <path d="M16,22 Q32,16 48,21" fill="none" stroke="#fff3b0" stroke-width="2.6" stroke-linecap="round"/>
      </svg>`;
    case 1003:
      return `<svg viewBox="0 0 64 64">
        <path d="M14,12 L50,12 L55,54 L44,54 L41,28 L23,28 L20,54 L9,54 Z" fill="#ef476f" ${s}/>
        <path d="M16,16 L48,16 L47,23 L17,23 Z" fill="#ff9ebb" opacity="0.5"/>
        <ellipse cx="32" cy="19" rx="7" ry="2.8" fill="#4a3228"/>
      </svg>`;
    case 1004:
      return `<svg viewBox="0 0 64 64">
        <path d="M9,28 L55,28 Q50,55 32,55 Q14,55 9,28 Z" fill="#f4a261" ${s}/>
        <ellipse cx="32" cy="28" rx="23" ry="7.5" fill="#e76f51" ${s}/>
        <path d="M19,27 Q26,23 32,27 Q39,23 45,27" fill="none" stroke="#ffd166" stroke-width="3"/>
        <path d="M20,18 Q16,10 22,5 M32,16 Q28,8 34,3 M44,18 Q40,10 46,5" fill="none" stroke="#52b788" stroke-width="3.2" stroke-linecap="round"/>
      </svg>`;
    case 1005:
      return `<svg viewBox="0 0 64 64">
        <path d="M26,58 L27,32 Q20,10 34,8 Q46,9 43,28 L39,58 Z" fill="#ffd60a" ${s}/>
        <ellipse cx="40" cy="20" rx="8" ry="5.5" fill="#ef476f" ${s}/>
        <circle cx="31" cy="15" r="2.8" fill="#4a3228"/><circle cx="30" cy="14" r="1" fill="#fff"/>
      </svg>`;
    case 1006:
      return `<svg viewBox="0 0 64 64">
        <rect x="29" y="42" width="6" height="17" rx="2" fill="#8d5b34" ${s}/>
        <circle cx="32" cy="26" r="22" fill="#f4a261" ${s}/>
        <circle cx="32" cy="26" r="16" fill="#ffd166" stroke="#b5651d" stroke-width="2.2" stroke-dasharray="4 3"/>
        <text x="32" y="32" text-anchor="middle" font-size="14" font-weight="900" fill="#9b2226">加薪</text>
      </svg>`;
    case 1007:
      return `<svg viewBox="0 0 64 64">
        <path d="M22,12 Q32,4 42,12" fill="none" stroke="#4a3228" stroke-width="4" stroke-linecap="round"/>
        <rect x="10" y="13" width="44" height="40" rx="6" fill="#00b4d8" ${s}/>
        <rect x="10" y="13" width="44" height="11" rx="4" fill="#0077b6" ${s}/>
        <text x="32" y="42" text-anchor="middle" font-size="15" font-weight="900" fill="#fff">急送</text>
      </svg>`;
    case 1008:
      return `<svg viewBox="0 0 64 64">
        <path d="M32,54 L6,20 Q32,2 58,20 Z" fill="#ff4d6d" ${s}/>
        <path d="M32,54 L18,16 M32,54 L32,10 M32,54 L46,16" stroke="#ffd166" stroke-width="2.2"/>
        <circle cx="32" cy="52" r="4" fill="#ffd166" ${s}/>
      </svg>`;
    case 1009:
      return `<svg viewBox="0 0 64 64">
        <rect x="26" y="26" width="12" height="32" rx="5" fill="#6c757d" ${s}/>
        <rect x="28" y="34" width="4" height="10" rx="2" fill="#ff4d6d"/>
        <line x1="32" y1="26" x2="32" y2="4" stroke="#ff006e" stroke-width="5" stroke-linecap="round"/>
        <circle cx="32" cy="5" r="4.5" fill="#ff006e"/>
      </svg>`;
    case 1010:
      return `<svg viewBox="0 0 64 64">
        <polygon points="18,16 46,16 41,56 23,56" fill="#6f4e37" ${s}/>
        <rect x="14" y="12" width="36" height="6" rx="3" fill="#ffffff" ${s}/>
        <line x1="37" y1="2" x2="32" y2="26" stroke="#40c9a2" stroke-width="4" stroke-linecap="round"/>
        <rect x="24" y="24" width="8" height="8" rx="1.5" fill="#caf0f8" opacity="0.85"/>
        <rect x="33" y="33" width="7" height="7" rx="1.5" fill="#caf0f8" opacity="0.85"/>
      </svg>`;
    case 1011:
      return `<svg viewBox="0 0 64 64">
        <circle cx="32" cy="32" r="22" fill="#bc6c25" ${s}/>
        <circle cx="32" cy="32" r="16" fill="#dda15e" stroke="#603808" stroke-width="2.4"/>
        <text x="32" y="38" text-anchor="middle" font-size="14" font-weight="900" fill="#582f0e">五仁</text>
      </svg>`;
    case 1012:
      return `<svg viewBox="0 0 64 64">
        <rect x="28.5" y="24" width="7" height="36" rx="3" fill="#ced4da" ${s}/>
        <rect x="27" y="42" width="10" height="14" rx="2" fill="#495057" ${s}/>
        <path d="M13,5 Q13,27 32,27 Q51,27 51,5" fill="none" stroke="#4a3228" stroke-width="9" stroke-linecap="round"/>
        <path d="M13,5 Q13,27 32,27 Q51,27 51,5" fill="none" stroke="#e9ecef" stroke-width="4.5" stroke-linecap="round"/>
      </svg>`;
    case 1013:
      return `<svg viewBox="0 0 64 64">
        <rect x="28.5" y="24" width="7" height="35" rx="3" fill="#e6be9a" ${s}/>
        <path d="M12,24 Q32,2 52,24 Z" fill="#ef476f" ${s}/>
        <path d="M18,21 Q32,8 42,16" fill="none" stroke="#ff9ebb" stroke-width="2.5" stroke-linecap="round"/>
      </svg>`;
    case 1014:
      return `<svg viewBox="0 0 64 64">
        <rect x="28" y="36" width="8" height="23" rx="3.5" fill="#6c757d" ${s}/>
        <circle cx="32" cy="22" r="19" fill="#343a40" ${s}/>
        <circle cx="32" cy="22" r="13" fill="#495057" stroke="#adb5bd" stroke-width="1.8"/>
      </svg>`;
    case 1015:
      return `<svg viewBox="0 0 64 64">
        <rect x="16" y="12" width="32" height="38" rx="11" fill="#ffffff" ${s}/>
        <line x1="16" y1="25" x2="48" y2="25" stroke="#4a3228" stroke-width="2.2"/>
        <circle cx="32" cy="36" r="3.2" fill="#40c9a2"/>
      </svg>`;
    default: {
      const emojiMap = {
        2001: "💥", 2002: "🌪️", 2003: "🛌", 2004: "🫳", 2005: "💢",
        2006: "💪", 2007: "💨", 2008: "⚡", 2009: "📓", 2010: "🍖",
        9001: "🔥", 9002: "🌀", 9003: "🚀", 9004: "❤️",
      };
      const ch = emojiMap[Number(id)] || "✨";
      return `<svg viewBox="0 0 64 64">
        <circle cx="32" cy="32" r="26" fill="#fff3b0" ${s}/>
        <text x="32" y="42" text-anchor="middle" font-size="28">${ch}</text>
      </svg>`;
    }
  }
}
