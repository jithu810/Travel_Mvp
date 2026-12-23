import Image from 'next/image';
import styles from './landing.module.css';

/** Drawn from the mobile Journey Story screen. Replace with a real screenshot before launch. */
export function PhonePreview() {
  return <div className={styles.phone} role="img" aria-label="The app showing a journey story: a map with four numbered stops, a photo card for Mattupetty, and a slider to start the trip">
    <div className={styles.phoneMap}>
      <svg viewBox="0 0 290 262" width="290" height="262" aria-hidden="true">
        <path d="M0 0H290V262H0Z" fill="#1A2E46" />
        <path d="M-10 70C50 40 90 90 140 66S240 20 300 52V-10H-10Z" fill="#1F3A4C" />
        <path d="M-10 268C40 206 96 236 142 214S236 190 300 222V270H-10Z" fill="#1F3A4C" />
        <path d="M176 112c22-14 46-4 50 12s-22 24-40 18-26-20-10-30Z" fill="#2C5F8F" />
        <path d="M-6 150C50 130 60 180 116 160S196 84 296 96M70 -6C86 60 54 120 96 268" fill="none" stroke="#34506E" strokeWidth="3" />
        <path d="M52 208C76 176 92 182 122 162S160 120 178 108 216 74 242 52" fill="none" stroke="#FFB23E" strokeWidth="5" strokeLinecap="round" />
        <g fontSize="13" fontWeight="700" textAnchor="middle">
          <circle cx="52" cy="208" r="13" fill="#F1F5FC" /><text x="52" y="212.5" fill="#0B1220">1</text>
          <circle cx="122" cy="162" r="16" fill="#6546CD" stroke="#FFFFFF" strokeWidth="3" /><text x="122" y="166.5" fill="#FFFFFF">2</text>
          <circle cx="178" cy="108" r="13" fill="#F1F5FC" /><text x="178" y="112.5" fill="#0B1220">3</text>
          <circle cx="242" cy="52" r="13" fill="#F1F5FC" /><text x="242" y="56.5" fill="#0B1220">4</text>
        </g>
      </svg>
      <div className={styles.phoneBuddy}><div className={styles.buddyRest} /></div>
    </div>
    <div className={styles.phoneCard}>
      <Image src="/images/munnar.jpg" alt="" fill sizes="270px" />
      <div><span>Stop 2 of 4</span><strong>Mattupetty</strong></div>
    </div>
    <p className={styles.phoneGuide}>Swipe cards to explore. Swipe below to start.</p>
    <div className={styles.phoneSlider}><span><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8h10M9 4l4 4-4 4" fill="none" stroke="#6546CD" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" /></svg></span>Start this journey</div>
    <div className={styles.phoneNav}><b>Explore</b><span>Search</span><span>Create</span><span>Account</span></div>
  </div>;
}
