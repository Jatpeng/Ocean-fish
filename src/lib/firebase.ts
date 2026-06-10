import { initializeApp } from 'firebase/app';
import { getAuth, signInAnonymously } from 'firebase/auth';
import { 
  getFirestore, 
  collection, 
  addDoc, 
  getDocs, 
  query, 
  orderBy, 
  limit, 
  doc, 
  getDocFromServer,
  Timestamp,
  serverTimestamp
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

// Initialize anonymous auth silently on boot if not already signed in
export async function ensureSignedIn() {
  try {
    if (!auth.currentUser) {
      await signInAnonymously(auth);
      console.log("Firebase Auth: Signed in anonymously.");
    }
  } catch (error: any) {
    if (error && error.code === 'auth/admin-restricted-operation') {
      console.warn("Firebase Auth: Anonymous auth is not enabled in Firebase Console. Continuing as unauthenticated guest (leaderboard operations will still work).");
    } else {
      console.warn("Firebase Auth: Could not sign in anonymously:", error?.message || error);
    }
  }
}

// Validation/Testing Connection block as required by Firebase integration skill
async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error("Please check your Firebase configuration.");
    }
  }
}
testConnection();

// Define Operation types according to Firebase integration skill guidelines
export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
  }
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null) {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid || null,
      email: auth.currentUser?.email || null,
      emailVerified: auth.currentUser?.emailVerified || null,
      isAnonymous: auth.currentUser?.isAnonymous || null,
      tenantId: auth.currentUser?.tenantId || null,
    },
    operationType,
    path
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export interface LeaderboardRecord {
  id?: string;
  username: string;
  score: number;
  achievementsCount: number;
  maxFishType: string;
  createdAt: Date;
}

// Fetch top scores
export async function getLeaderboard(limitCount = 20): Promise<LeaderboardRecord[]> {
  const path = 'leaderboard';
  try {
    await ensureSignedIn();
    const leaderboardCol = collection(db, path);
    const q = query(leaderboardCol, orderBy('score', 'desc'), limit(limitCount));
    const querySnapshot = await getDocs(q);
    
    const records: LeaderboardRecord[] = [];
    querySnapshot.forEach((docSnap) => {
      const data = docSnap.data();
      records.push({
        id: docSnap.id,
        username: data.username || '匿名海洋勇士',
        score: Number(data.score) || 0,
        achievementsCount: Number(data.achievementsCount) || 0,
        maxFishType: data.maxFishType || '小鱼仔',
        createdAt: data.createdAt instanceof Timestamp ? data.createdAt.toDate() : new Date(data.createdAt)
      });
    });
    return records;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
    return [];
  }
}

// Add a score entry
export async function submitScore(record: Omit<LeaderboardRecord, 'createdAt'>): Promise<string> {
  const path = 'leaderboard';
  try {
    await ensureSignedIn();
    const leaderboardCol = collection(db, path);
    const docRef = await addDoc(leaderboardCol, {
      username: record.username,
      score: record.score,
      achievementsCount: record.achievementsCount,
      maxFishType: record.maxFishType,
      createdAt: serverTimestamp()
    });
    return docRef.id;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
    return '';
  }
}
