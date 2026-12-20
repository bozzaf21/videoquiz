const POS_MAP: Record<string, string> = {
  verb: 'Động từ',
  noun: 'Danh từ',
  adjective: 'Tính từ',
  adj: 'Tính từ',
  adverb: 'Trạng từ',
  adv: 'Trạng từ',
  pronoun: 'Đại từ',
  preposition: 'Giới từ',
  conjunction: 'Liên từ',
  interjection: 'Thán từ',
  article: 'Mạo từ',
  determiner: 'Từ hạn định',
  phrase: 'Cụm từ',
  idiom: 'Thành ngữ',
  phrasal: 'Cụm động từ',
  'phrasal verb': 'Cụm động từ',
};

export function formatPosVi(pos?: string): string {
  if (!pos) return '';
  const key = pos.trim().toLowerCase();
  return POS_MAP[key] || pos.trim();
}
