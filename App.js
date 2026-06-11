import Groq from 'groq-sdk';
import { initializeApp } from 'firebase/app';
import { getDatabase, ref, push, onValue, set } from 'firebase/database';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useRef, useState, useEffect } from 'react';
import * as ImageManipulator from 'expo-image-manipulator';
import RNBluetoothClassic from 'react-native-bluetooth-classic';
import {
  ActivityIndicator,
  Alert,
  Image,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  StatusBar,
  PermissionsAndroid,
  Platform,
} from 'react-native';

const firebaseConfig = {
  apiKey: "AIzaSyBDhzKyYsURgeaOWK9VtpUhHGDbLpSReD8",
  authDomain: "caloriecounter-cdb0e.firebaseapp.com",
  databaseURL: "https://caloriecounter-cdb0e-default-rtdb.firebaseio.com",
  projectId: "caloriecounter-cdb0e",
  storageBucket: "caloriecounter-cdb0e.firebasestorage.app",
  messagingSenderId: "916828079718",
  appId: "1:916828079718:web:86b9141fe3e68691f14fa7",
};

const firebaseApp = initializeApp(firebaseConfig);
const db = getDatabase(firebaseApp);

const groq = new Groq({
  apiKey: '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',
  dangerouslyAllowBrowser: true,
});

const HC05_NAME = 'KT6368A-SPP-2.1';

export default function App() {
  const [permission, requestPermission] = useCameraPermissions();
  const [loading, setLoading] = useState(false);
  const [loadingText, setLoadingText] = useState('');
  const [foodItems, setFoodItems] = useState([]);
  const [totalCalories, setTotalCalories] = useState(0);
  const [capturedImage, setCapturedImage] = useState(null);
  const [history, setHistory] = useState([]);
  const [showHistory, setShowHistory] = useState(false);
  const [btStatus, setBtStatus] = useState('disconnected');
  const cameraRef = useRef(null);
  const btDevice = useRef(null);

  useEffect(() => {
    const mealsRef = ref(db, 'meals');
    onValue(mealsRef, (snapshot) => {
      const data = snapshot.val();
      if (data) {
        const list = Object.entries(data)
          .map(([id, val]) => ({ id, ...val }))
          .sort((a, b) => b.timestamp - a.timestamp)
          .slice(0, 20);
        setHistory(list);
      } else {
        setHistory([]);
      }
    });

    connectBluetooth();
  }, []);

  const requestBluetoothPermissions = async () => {
    if (Platform.OS === 'android') {
      const granted = await PermissionsAndroid.requestMultiple([
        PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
        PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
        PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
      ]);
      return Object.values(granted).every(
        v => v === PermissionsAndroid.RESULTS.GRANTED
      );
    }
    return true;
  };

  const connectBluetooth = async () => {
    try {
      setBtStatus('connecting');
      await requestBluetoothPermissions();

      const paired = await RNBluetoothClassic.getBondedDevices();
      const hc05 = paired.find(d => d.name === HC05_NAME);

      if (!hc05) {
        setBtStatus('disconnected');
        Alert.alert('HC-05 not found', 'Make sure HC-05 is paired in Bluetooth settings.');
        return;
      }

      const connected = await hc05.connect();
      if (connected) {
        btDevice.current = hc05;
        setBtStatus('connected');
        console.log('HC-05 connected!');
        // Give HC-05 300ms to settle then tell LCD to show idle screen
        setTimeout(() => sendBT('CMD:READY\n'), 300);
      }
    } catch (error) {
      console.error('Bluetooth error:', error.message);
      setBtStatus('disconnected');
    }
  };

  // Send a raw string command to the Arduino over Bluetooth
  const sendBT = async (msg) => {
    try {
      if (btDevice.current) {
        await btDevice.current.write(msg);
        console.log('BT sent:', msg.trim());
      }
    } catch (error) {
      console.error('BT send error:', error.message);
    }
  };

  // Send meal result to LCD.
  // Format: "MEAL:<name>|<calories>|<level>\n"
  // Arduino scrolls name+cal on line 1, level on line 2.
  const sendMealToLCD = async (foodItems, totalCalories) => {
    const names = foodItems.map(f => f.name).join(', ');
    const level = totalCalories > 500 ? 'HIGH' : totalCalories > 250 ? 'MED' : 'LOW';
    // Truncate names to 40 chars so BT buffer stays safe
    const safeName = names.length > 40 ? names.substring(0, 40) : names;
    await sendBT(`MEAL:${safeName}|${totalCalories}|${level}\n`);
  };

  if (!permission) return <View />;

  if (!permission.granted) {
    return (
      <View style={styles.permContainer}>
        <StatusBar barStyle="light-content" />
        <View style={styles.permIconCircle}>
          <Text style={styles.permIconText}>CAM</Text>
        </View>
        <Text style={styles.permTitle}>Camera Access Needed</Text>
        <Text style={styles.permMessage}>
          We need your camera to scan and analyze food items
        </Text>
        <TouchableOpacity style={styles.permButton} onPress={requestPermission}>
          <Text style={styles.permButtonText}>Grant Permission</Text>
        </TouchableOpacity>
      </View>
    );
  }

  const saveMeal = async (items, total) => {
    try {
      const mealsRef = ref(db, 'meals');
      await push(mealsRef, {
        foods: items,
        totalCalories: total,
        timestamp: Date.now(),
        date: new Date().toLocaleDateString(),
        time: new Date().toLocaleTimeString(),
      });
    } catch (error) {
      console.error('Firebase save error:', error.message);
    }
  };

  const clearHistory = async () => {
    try {
      const mealsRef = ref(db, 'meals');
      await set(mealsRef, null);
      setHistory([]);
      // Reset Arduino total counter and show idle screen on LCD
      await sendBT('CMD:RESET\n');
    } catch (error) {
      console.error('Clear error:', error.message);
    }
  };

  const compressImage = async (uri) => {
    const result = await ImageManipulator.manipulateAsync(
      uri,
      [{ resize: { width: 600 } }],
      { compress: 0.4, format: ImageManipulator.SaveFormat.JPEG, base64: true }
    );
    return result.base64;
  };

  const analyzeFood = async (base64Image) => {
    const response = await groq.chat.completions.create({
      model: 'meta-llama/llama-4-scout-17b-16e-instruct',
      max_tokens: 1024,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'image_url',
              image_url: { url: `data:image/jpeg;base64,${base64Image}` },
            },
            {
              type: 'text',
              text: `You are a food recognition and nutrition AI.
ONLY identify actual edible food items in this image.
If you see NO food at all, return an empty array: []

Rules:
- ONLY list items that are actual food or drinks people consume
- Do NOT list plates, bowls, utensils, hands, devices, furniture, packaging
- Be specific: say "vanilla ice cream" not "dessert", "banana" not "fruit"
- Estimate the realistic standard serving amount of each item as it visually appears in the image
- Return grams as a separate numeric field (e.g. a medium banana = 118, a cup of rice = 200)
- Calculate the actual calories for that estimated gram amount, NOT per 100g
- List every distinct food item separately

Respond ONLY with a valid JSON array, no explanation, no markdown:
[
  {"name": "banana", "grams": 118, "calories": 105},
  {"name": "white rice", "grams": 200, "calories": 260}
]
If no food found return exactly: []`,
            },
          ],
        },
      ],
    });

    const text = response.choices[0].message.content.trim();
    const clean = text.replace(/```json|```/g, '').trim();
    return JSON.parse(clean);
  };

  const takePicture = async () => {
    if (cameraRef.current) {
      try {
        setLoading(true);
        setFoodItems([]);
        setTotalCalories(0);
        setCapturedImage(null);
        setLoadingText('Taking photo...');

        const photo = await cameraRef.current.takePictureAsync({ base64: false });
        setCapturedImage(photo.uri);

        setLoadingText('Compressing image...');
        const compressedBase64 = await compressImage(photo.uri);

        setLoadingText('Analyzing with AI...');
        const detected = await analyzeFood(compressedBase64);

        const BLACKLIST = [
          'keyboard', 'monitor', 'screen', 'phone', 'laptop', 'computer',
          'table', 'desk', 'hand', 'finger', 'background', 'floor', 'wall',
          'utensil', 'fork', 'spoon', 'knife', 'napkin', 'cloth', 'paper',
        ];

        const foodOnly = detected.filter(item =>
          !BLACKLIST.some(bad => item.name.toLowerCase().includes(bad))
          && item.calories > 0
        );

        if (!foodOnly || foodOnly.length === 0) {
          Alert.alert('No food detected', 'Point your camera directly at food!');
          setCapturedImage(null);
          return;
        }

        const total = foodOnly.reduce((sum, item) => sum + item.calories, 0);
        setFoodItems(foodOnly);
        setTotalCalories(total);

        setLoadingText('Sending to LCD...');
        await sendMealToLCD(foodOnly, total);

        setLoadingText('Saving to history...');
        await saveMeal(foodOnly, total);

      } catch (error) {
        console.error('Error:', error.message);
        Alert.alert('Error', error.message);
        setCapturedImage(null);
      } finally {
        setLoading(false);
        setLoadingText('');
      }
    }
  };

  const resetScan = () => {
    setFoodItems([]);
    setTotalCalories(0);
    setCapturedImage(null);
  };

  const getLevel = (cal) => {
    if (cal <= 250) return {
      color: '#44CC88',
      bg: 'rgba(68,204,136,0.12)',
      border: 'rgba(68,204,136,0.4)',
      label: 'Low calorie — safe!',
      relay: 'Relay OFF',
      relayColor: '#44CC88',
      relayBg: 'rgba(68,204,136,0.08)',
      relayBorder: 'rgba(68,204,136,0.2)',
    };
    if (cal <= 500) return {
      color: '#FFB344',
      bg: 'rgba(255,179,68,0.12)',
      border: 'rgba(255,179,68,0.4)',
      label: 'Moderate — be mindful',
      relay: 'Relay ON',
      relayColor: '#FF4444',
      relayBg: 'rgba(255,68,68,0.08)',
      relayBorder: 'rgba(255,68,68,0.2)',
    };
    return {
      color: '#FF4444',
      bg: 'rgba(255,68,68,0.12)',
      border: 'rgba(255,68,68,0.4)',
      label: 'High calorie — watch out!',
      relay: 'Relay ON',
      relayColor: '#FF4444',
      relayBg: 'rgba(255,68,68,0.08)',
      relayBorder: 'rgba(255,68,68,0.2)',
    };
  };

  const level = getLevel(totalCalories);
  const today = new Date().toLocaleDateString();
  const todayTotal = history
    .filter(m => m.date === today)
    .reduce((sum, m) => sum + m.totalCalories, 0);

  const btColor = btStatus === 'connected' ? '#44CC88' : btStatus === 'connecting' ? '#FFB344' : '#FF4444';
  const btLabel = btStatus === 'connected' ? 'BT Connected' : btStatus === 'connecting' ? 'Connecting...' : 'BT Off';

  return (
    <View style={styles.container}>
      <StatusBar barStyle="light-content" />

      {capturedImage ? (
        <Image source={{ uri: capturedImage }} style={styles.camera} />
      ) : (
        <CameraView style={styles.camera} ref={cameraRef} facing="back" />
      )}

      <View style={styles.uiLayer}>

        <View style={styles.header}>
          <View style={[styles.headerDot, {
            backgroundColor: capturedImage ? '#FF4444' : '#6C63FF',
          }]} />
          <Text style={styles.headerTitle}>Calorie Scanner</Text>
          {capturedImage && (
            <View style={styles.frozenBadge}>
              <Text style={styles.frozenText}>PHOTO</Text>
            </View>
          )}

          <TouchableOpacity onPress={connectBluetooth} style={[styles.btBadge, { borderColor: btColor }]}>
            <View style={[styles.btDot, { backgroundColor: btColor }]} />
            <Text style={[styles.btText, { color: btColor }]}>{btLabel}</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.historyBtn}
            onPress={() => setShowHistory(!showHistory)}
          >
            <Text style={styles.historyBtnText}>
              {showHistory ? 'Camera' : 'History'}
            </Text>
          </TouchableOpacity>
        </View>

        {showHistory ? (
          <View style={styles.historyPanel}>
            <View style={styles.todayRow}>
              <Text style={styles.todayLabel}>Today's total</Text>
              <Text style={[styles.todayValue, {
                color: todayTotal > 250 ? '#FF4444' : '#44CC88',
              }]}>
                {todayTotal} kcal
              </Text>
              <TouchableOpacity
                style={styles.clearBtn}
                onPress={() =>
                  Alert.alert(
                    'Clear History',
                    'Are you sure you want to delete all meals?',
                    [
                      { text: 'Cancel', style: 'cancel' },
                      { text: 'Clear', style: 'destructive', onPress: clearHistory },
                    ]
                  )
                }
              >
                <Text style={styles.clearBtnText}>Clear</Text>
              </TouchableOpacity>
            </View>

            <View style={styles.divider} />

            <ScrollView showsVerticalScrollIndicator={false}>
              {history.length === 0 ? (
                <Text style={styles.emptyText}>No meals saved yet</Text>
              ) : (
                history.map((meal) => (
                  <View key={meal.id} style={styles.historyRow}>
                    <View style={styles.historyLeft}>
                      <Text style={styles.historyFoods}>
                        {meal.foods.map(f => f.name).join(', ')}
                      </Text>
                      <Text style={styles.historyTime}>
                        {meal.date} · {meal.time}
                      </Text>
                    </View>
                    <Text style={styles.historyCal}>
                      {meal.totalCalories} kcal
                    </Text>
                  </View>
                ))
              )}
            </ScrollView>
          </View>
        ) : (
          <View style={styles.bottom}>

            {loading && (
              <View style={styles.loadingCard}>
                <ActivityIndicator size="small" color="#6C63FF" />
                <Text style={styles.loadingText}>{loadingText}</Text>
              </View>
            )}

            {!loading && foodItems.length > 0 && (
              <View style={styles.resultCard}>
                <Text style={styles.cardTitle}>
                  {foodItems.length === 1
                    ? '1 item detected'
                    : `${foodItems.length} items detected`}
                </Text>

                <View style={styles.divider} />

                <ScrollView
                  style={styles.foodList}
                  showsVerticalScrollIndicator={false}
                  nestedScrollEnabled
                >
                  {foodItems.map((item, i) => (
                    <View key={i} style={styles.foodRow}>
                      <View style={styles.foodDot} />
                      <View style={{ flex: 1 }}>
                        <Text style={styles.foodName}>{item.name}</Text>
                        {item.grams ? (
                          <Text style={styles.foodGrams}>~{item.grams}g</Text>
                        ) : null}
                      </View>
                      <Text style={styles.foodCal}>{item.calories} kcal</Text>
                    </View>
                  ))}
                </ScrollView>

                <View style={styles.divider} />

                <Text style={styles.totalLabel}>Total calories</Text>
                <Text style={[styles.totalValue, { color: level.color }]}>
                  {totalCalories} kcal
                </Text>

                <View style={[styles.badge, {
                  backgroundColor: level.bg,
                  borderColor: level.border,
                }]}>
                  <Text style={[styles.badgeText, { color: level.color }]}>
                    {level.label}
                  </Text>
                </View>

                <View style={[styles.relayBox, {
                  backgroundColor: level.relayBg,
                  borderColor: level.relayBorder,
                }]}>
                  <Text style={styles.relayLabel}>Arduino relay</Text>
                  <View style={[styles.relayDot, { backgroundColor: level.relayColor }]} />
                  <Text style={[styles.relayValue, { color: level.relayColor }]}>
                    {level.relay}
                  </Text>
                </View>

                <View style={styles.savedBadge}>
                  <Text style={styles.savedText}>✓ Saved to history</Text>
                </View>

                <TouchableOpacity style={styles.rescanBtn} onPress={resetScan}>
                  <Text style={styles.rescanText}>Scan again</Text>
                </TouchableOpacity>
              </View>
            )}

            {!loading && foodItems.length === 0 && (
              <View style={styles.scanSection}>
                <Text style={styles.hint}>
                  {capturedImage
                    ? 'Analyzing your food...'
                    : 'Point camera at your food'}
                </Text>
                {!capturedImage && (
                  <TouchableOpacity
                    style={styles.scanBtn}
                    onPress={takePicture}
                    activeOpacity={0.85}
                  >
                    <Text style={styles.scanBtnText}>Scan Food</Text>
                  </TouchableOpacity>
                )}
              </View>
            )}

          </View>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#000' },
  camera: { ...StyleSheet.absoluteFillObject },
  uiLayer: { flex: 1, justifyContent: 'space-between' },

  header: {
    paddingTop: 58,
    paddingBottom: 14,
    alignItems: 'center',
    backgroundColor: 'rgba(0,0,0,0.55)',
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 16,
  },
  headerDot: { width: 8, height: 8, borderRadius: 4 },
  headerTitle: {
    color: '#fff',
    fontSize: 17,
    fontWeight: '600',
    letterSpacing: 0.3,
    flex: 1,
  },
  frozenBadge: {
    backgroundColor: 'rgba(255,68,68,0.2)',
    borderRadius: 8,
    borderWidth: 0.5,
    borderColor: 'rgba(255,68,68,0.4)',
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  frozenText: { color: '#FF4444', fontSize: 10, fontWeight: '700', letterSpacing: 1 },

  btBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 10,
    borderWidth: 0.5,
    paddingHorizontal: 8,
    paddingVertical: 4,
    gap: 4,
  },
  btDot: { width: 6, height: 6, borderRadius: 3 },
  btText: { fontSize: 10, fontWeight: '600' },

  historyBtn: {
    backgroundColor: 'rgba(108,99,255,0.2)',
    borderRadius: 12,
    borderWidth: 0.5,
    borderColor: 'rgba(108,99,255,0.4)',
    paddingHorizontal: 12,
    paddingVertical: 5,
  },
  historyBtnText: { color: '#6C63FF', fontSize: 12, fontWeight: '600' },

  historyPanel: {
    flex: 1,
    backgroundColor: 'rgba(8,8,12,0.96)',
    margin: 12,
    borderRadius: 24,
    padding: 18,
    borderWidth: 0.5,
    borderColor: 'rgba(255,255,255,0.08)',
  },
  todayRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },
  todayLabel: { color: '#888', fontSize: 13 },
  todayValue: { fontSize: 22, fontWeight: '700', flex: 1, marginLeft: 8 },
  historyRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 12,
    borderBottomWidth: 0.5,
    borderBottomColor: 'rgba(255,255,255,0.06)',
  },
  historyLeft: { flex: 1, marginRight: 8 },
  historyFoods: {
    color: '#e8e8e8',
    fontSize: 13,
    textTransform: 'capitalize',
    marginBottom: 3,
  },
  historyTime: { color: '#555', fontSize: 11 },
  historyCal: { color: '#FFB344', fontSize: 13, fontWeight: '600' },
  emptyText: { color: '#555', fontSize: 13, textAlign: 'center', marginTop: 40 },

  clearBtn: {
    backgroundColor: 'rgba(255,68,68,0.15)',
    borderRadius: 10,
    borderWidth: 0.5,
    borderColor: 'rgba(255,68,68,0.4)',
    paddingHorizontal: 12,
    paddingVertical: 5,
  },
  clearBtnText: { color: '#FF4444', fontSize: 12, fontWeight: '600' },

  bottom: {
    paddingBottom: 48,
    paddingHorizontal: 16,
    gap: 12,
    alignItems: 'center',
  },

  loadingCard: {
    backgroundColor: 'rgba(0,0,0,0.78)',
    borderRadius: 16,
    paddingHorizontal: 24,
    paddingVertical: 16,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderWidth: 0.5,
    borderColor: 'rgba(255,255,255,0.1)',
  },
  loadingText: { color: '#fff', fontSize: 14 },

  resultCard: {
    backgroundColor: 'rgba(8,8,12,0.94)',
    borderRadius: 24,
    padding: 18,
    width: '100%',
    gap: 10,
    alignItems: 'center',
    borderWidth: 0.5,
    borderColor: 'rgba(255,255,255,0.08)',
  },
  cardTitle: { color: '#fff', fontSize: 15, fontWeight: '600' },
  divider: { width: '100%', height: 0.5, backgroundColor: 'rgba(255,255,255,0.1)' },

  foodList: { width: '100%', maxHeight: 140 },
  foodRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 9,
    borderBottomWidth: 0.5,
    borderBottomColor: 'rgba(255,255,255,0.06)',
    gap: 8,
  },
  foodDot: { width: 5, height: 5, borderRadius: 3, backgroundColor: '#6C63FF' },
  foodName: {
    color: '#e8e8e8',
    fontSize: 13,
    flex: 1,
    textTransform: 'capitalize',
  },
  foodGrams: { color: '#888', fontSize: 11, marginTop: 1 },
  foodCal: { color: '#FFB344', fontSize: 13, fontWeight: '600' },

  totalLabel: { color: '#666', fontSize: 12 },
  totalValue: { fontSize: 44, fontWeight: '700', letterSpacing: -1 },

  badge: {
    borderRadius: 20,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 5,
  },
  badgeText: { fontSize: 12, fontWeight: '600' },

  relayBox: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 12,
    borderWidth: 0.5,
    paddingHorizontal: 14,
    paddingVertical: 9,
    width: '100%',
    gap: 8,
  },
  relayLabel: { color: '#888', fontSize: 12, flex: 1 },
  relayDot: { width: 7, height: 7, borderRadius: 4 },
  relayValue: { fontSize: 12, fontWeight: '600' },

  savedBadge: {
    backgroundColor: 'rgba(68,204,136,0.1)',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderWidth: 0.5,
    borderColor: 'rgba(68,204,136,0.3)',
  },
  savedText: { color: '#44CC88', fontSize: 11 },

  rescanBtn: {
    borderRadius: 20,
    borderWidth: 0.5,
    borderColor: 'rgba(255,255,255,0.2)',
    paddingHorizontal: 20,
    paddingVertical: 7,
  },
  rescanText: { color: 'rgba(255,255,255,0.6)', fontSize: 12 },

  scanSection: { alignItems: 'center', gap: 10 },
  hint: { color: 'rgba(255,255,255,0.45)', fontSize: 13 },
  scanBtn: {
    backgroundColor: '#6C63FF',
    paddingHorizontal: 48,
    paddingVertical: 16,
    borderRadius: 32,
  },
  scanBtnText: { color: '#fff', fontSize: 17, fontWeight: '600' },

  permContainer: {
    flex: 1,
    backgroundColor: '#0a0a0f',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 32,
    gap: 16,
  },
  permIconCircle: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: 'rgba(108,99,255,0.15)',
    borderWidth: 1,
    borderColor: 'rgba(108,99,255,0.3)',
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 8,
  },
  permIconText: { color: '#6C63FF', fontSize: 13, fontWeight: '600' },
  permTitle: { color: '#fff', fontSize: 22, fontWeight: '600' },
  permMessage: { color: '#666', fontSize: 14, textAlign: 'center', lineHeight: 22 },
  permButton: {
    backgroundColor: '#6C63FF',
    paddingHorizontal: 32,
    paddingVertical: 14,
    borderRadius: 30,
    marginTop: 8,
  },
  permButtonText: { color: '#fff', fontSize: 15, fontWeight: '600' },
});