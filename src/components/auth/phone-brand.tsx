import Image from 'next/image';
import Link from 'next/link';
import styles from './phone-auth.module.css';

/** Email links open these pages directly, so phones get the app's logo row in place of the hidden website header. */
export function PhoneBrand() {
  return <><Link href="/" className={`${styles.phoneOnly} ${styles.brand}`}><Image src="/images/app/logo.png" alt="" width={28} height={28} />Journey Buddy</Link><div aria-hidden="true" className={`${styles.phoneOnly} ${styles.space}`} /></>;
}
