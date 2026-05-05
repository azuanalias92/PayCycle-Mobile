import AsyncStorage from '@react-native-async-storage/async-storage';
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import Sound from 'react-native-sound';
import {
  ActivityIndicator,
  Alert,
  Animated,
  Image,
  KeyboardAvoidingView,
  Linking,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  SafeAreaProvider,
  SafeAreaView,
  useSafeAreaInsets,
} from 'react-native-safe-area-context';

const API_BASE_URL = 'https://paycycle-api.traone.workers.dev';
const APP_AUTH_REDIRECT_URI = 'paycycle://auth/callback';
const SESSION_STORAGE_KEY = 'paycycle.session';
const DEMO_COMMITMENTS_STORAGE_KEY = 'paycycle.demo.commitments';
const APP_LOGO = require('./assets/icon/paycycle.png');
const PAID_SOUND = require('./assets/sounds/paid.wav');

type User = {
  id: string;
  email: string;
  name: string;
  avatar_url: string | null;
  created_at?: string;
  updated_at?: string;
};

type AuthResponse = {
  access_token: string;
  refresh_token: string;
  token_type: string;
  expires_in: number;
  user: User;
};

type StoredSession = {
  mode: 'api' | 'demo';
  accessToken: string;
  refreshToken: string;
  tokenType: string;
  expiresIn: number;
  user: User;
};

type CommitmentStatus = 'pending' | 'completed' | 'cancelled' | 'overdue';

type Commitment = {
  id: string;
  user_id: string;
  title: string;
  amount: number;
  paid_amount: number;
  due_date: string | null;
  status: CommitmentStatus;
  category: string | null;
  created_at: string;
  updated_at: string;
};

type CreateCommitmentForm = {
  title: string;
  amount: string;
  category: string;
};

type SummaryItemProps = {
  label: string;
  value: string;
  accentColor: string;
};

const SWIPE_ACTION_REVEAL_DISTANCE = 108;
const SWIPE_DELETE_TRIGGER_DISTANCE = 192;

const defaultCommitmentForm = (): CreateCommitmentForm => ({
  title: '',
  amount: '',
  category: '',
});

function App() {
  return (
    <SafeAreaProvider>
      <StatusBar barStyle="dark-content" backgroundColor="#f5f7fb" />
      <AppContent />
    </SafeAreaProvider>
  );
}

function AppContent() {
  const insets = useSafeAreaInsets();
  const [booting, setBooting] = useState(true);
  const [session, setSession] = useState<StoredSession | null>(null);
  const [commitments, setCommitments] = useState<Commitment[]>([]);
  const [loadingCommitments, setLoadingCommitments] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [submittingCommitment, setSubmittingCommitment] = useState(false);
  const [payingCommitmentId, setPayingCommitmentId] = useState<string | null>(
    null,
  );
  const [dashboardError, setDashboardError] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authenticating, setAuthenticating] = useState(false);
  const [addModalVisible, setAddModalVisible] = useState(false);
  const [editingCommitment, setEditingCommitment] = useState<Commitment | null>(
    null,
  );
  const [form, setForm] = useState<CreateCommitmentForm>(defaultCommitmentForm);

  const sessionRef = useRef<StoredSession | null>(null);
  const lastHandledAuthUrlRef = useRef<string | null>(null);

  useEffect(() => {
    Sound.setCategory('Playback', true);
  }, []);

  const persistSession = useCallback(
    async (nextSession: StoredSession | null) => {
      sessionRef.current = nextSession;
      setSession(nextSession);

      if (nextSession) {
        await AsyncStorage.setItem(
          SESSION_STORAGE_KEY,
          JSON.stringify(nextSession),
        );
        return;
      }

      await AsyncStorage.removeItem(SESSION_STORAGE_KEY);
    },
    [],
  );

  const persistDemoCommitments = useCallback(
    async (nextCommitments: Commitment[]) => {
      const sorted = sortCommitments(nextCommitments);
      setCommitments(sorted);
      await AsyncStorage.setItem(
        DEMO_COMMITMENTS_STORAGE_KEY,
        JSON.stringify(sorted),
      );
      return sorted;
    },
    [],
  );

  const loadDemoCommitments = useCallback(async () => {
    const storedCommitments = await AsyncStorage.getItem(
      DEMO_COMMITMENTS_STORAGE_KEY,
    );

    if (storedCommitments) {
      return sortCommitments(
        (JSON.parse(storedCommitments) as Commitment[]).map(
          normalizeDemoCommitmentForCurrentMonth,
        ),
      );
    }

    const initialCommitments = createInitialDemoCommitments();
    await AsyncStorage.setItem(
      DEMO_COMMITMENTS_STORAGE_KEY,
      JSON.stringify(initialCommitments),
    );
    return sortCommitments(initialCommitments);
  }, []);

  const handleIncomingAuthUrl = useCallback(
    async (url: string) => {
      if (
        !url.startsWith(APP_AUTH_REDIRECT_URI) ||
        lastHandledAuthUrlRef.current === url
      ) {
        return;
      }

      lastHandledAuthUrlRef.current = url;
      setAuthenticating(false);

      const result = parseAuthCallbackUrl(url);
      if (!result) {
        return;
      }

      if (result.type === 'error') {
        setAuthError(result.message);
        return;
      }

      setAuthError(null);
      setDashboardError(null);
      await persistSession(toStoredSession(result.payload));
    },
    [persistSession],
  );

  const refreshSession = useCallback(
    async (refreshToken: string) => {
      const response = await fetch(`${API_BASE_URL}/auth/refresh`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ refresh_token: refreshToken }),
      });

      if (!response.ok) {
        throw new Error(await getErrorMessage(response));
      }

      const payload = (await response.json()) as AuthResponse;
      const nextSession = toStoredSession(payload);
      await persistSession(nextSession);
      return nextSession;
    },
    [persistSession],
  );

  const apiRequest = useCallback(
    async <T,>(
      path: string,
      init: RequestInit = {},
      sessionOverride?: StoredSession | null,
      requiresAuth = true,
    ): Promise<T> => {
      let activeSession = sessionOverride ?? sessionRef.current;

      const makeRequest = async (accessToken?: string) => {
        const headers = new Headers(init.headers ?? {});
        headers.set('Accept', 'application/json');

        if (init.body && !headers.has('Content-Type')) {
          headers.set('Content-Type', 'application/json');
        }

        if (requiresAuth && accessToken) {
          headers.set('Authorization', `Bearer ${accessToken}`);
        }

        return fetch(`${API_BASE_URL}${path}`, {
          ...init,
          headers,
        });
      };

      if (requiresAuth && activeSession?.mode === 'demo') {
        throw new Error('Demo mode does not use the live API.');
      }

      if (requiresAuth && !activeSession?.accessToken) {
        throw new Error('Please sign in with Google first.');
      }

      let response = await makeRequest(activeSession?.accessToken);

      if (response.status === 401 && activeSession?.refreshToken) {
        try {
          activeSession = await refreshSession(activeSession.refreshToken);
          response = await makeRequest(activeSession.accessToken);
        } catch (error) {
          await persistSession(null);
          throw error;
        }
      }

      if (!response.ok) {
        const message = await getErrorMessage(response);

        if (response.status === 401) {
          await persistSession(null);
        }

        throw new Error(message);
      }

      const text = await response.text();
      return text ? (JSON.parse(text) as T) : (undefined as T);
    },
    [persistSession, refreshSession],
  );

  const fetchCommitments = useCallback(
    async (options?: {
      refresh?: boolean;
      sessionOverride?: StoredSession | null;
    }) => {
      const activeSession = options?.sessionOverride ?? sessionRef.current;

      if (!activeSession) {
        setCommitments([]);
        return;
      }

      if (options?.refresh) {
        setRefreshing(true);
      } else {
        setLoadingCommitments(true);
      }

      setDashboardError(null);

      try {
        if (activeSession.mode === 'demo') {
          const data = await loadDemoCommitments();
          setCommitments(data);
          return;
        }

        const data = await apiRequest<Commitment[]>(
          '/commitments',
          { method: 'GET' },
          activeSession,
        );
        setCommitments(sortCommitments(data));
      } catch (error) {
        setDashboardError(toErrorMessage(error));
      } finally {
        setLoadingCommitments(false);
        setRefreshing(false);
      }
    },
    [apiRequest, loadDemoCommitments],
  );

  useEffect(() => {
    let mounted = true;

    const bootstrap = async () => {
      try {
        const storedSession = await AsyncStorage.getItem(SESSION_STORAGE_KEY);

        if (storedSession && mounted) {
          const parsedSession = JSON.parse(
            storedSession,
          ) as Partial<StoredSession>;
          const normalizedSession = {
            ...parsedSession,
            mode: parsedSession.mode === 'demo' ? 'demo' : 'api',
          } as StoredSession;
          sessionRef.current = normalizedSession;
          setSession(normalizedSession);
        }
      } catch (error) {
        if (mounted) {
          setDashboardError(toErrorMessage(error));
        }
      } finally {
        if (mounted) {
          setBooting(false);
        }
      }
    };

    bootstrap();

    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    let active = true;

    const subscription = Linking.addEventListener('url', event => {
      handleIncomingAuthUrl(event.url).catch(error => {
        if (active) {
          setAuthenticating(false);
          setAuthError(toErrorMessage(error));
        }
      });
    });

    const consumeInitialUrl = async () => {
      try {
        const initialUrl = await Linking.getInitialURL();

        if (active && initialUrl) {
          await handleIncomingAuthUrl(initialUrl);
        }
      } catch (error) {
        if (active) {
          setAuthenticating(false);
          setAuthError(toErrorMessage(error));
        }
      }
    };

    consumeInitialUrl();

    return () => {
      active = false;
      subscription.remove();
    };
  }, [handleIncomingAuthUrl]);

  useEffect(() => {
    if (!session) {
      setCommitments([]);
      return;
    }

    fetchCommitments({ sessionOverride: session });
  }, [fetchCommitments, session]);

  const monthlyCommitments = useMemo(() => commitments, [commitments]);

  const summary = useMemo(() => {
    const totalAmount = monthlyCommitments.reduce(
      (sum, commitment) => sum + commitment.amount,
      0,
    );
    const paidAmount = monthlyCommitments.reduce(
      (sum, commitment) =>
        sum + Math.min(commitment.paid_amount, commitment.amount),
      0,
    );
    const paidCount = monthlyCommitments.filter(isCommitmentPaid).length;

    return {
      count: monthlyCommitments.length,
      totalAmount,
      paidAmount,
      remainingAmount: Math.max(totalAmount - paidAmount, 0),
      paidCount,
    };
  }, [monthlyCommitments]);

  const dashboardContentStyle = useMemo(
    () => [styles.scrollContent, { paddingBottom: insets.bottom + 40 }],
    [insets.bottom],
  );

  const authScreenStyle = useMemo(
    () => [styles.authScreen, { paddingBottom: Math.max(insets.bottom, 24) }],
    [insets.bottom],
  );

  const handleTemporaryBypass = useCallback(async () => {
    setAuthError(null);
    setDashboardError(null);
    setAuthenticating(false);
    const demoSession = createDemoSession();
    await persistSession(demoSession);
    const demoCommitments = await loadDemoCommitments();
    setCommitments(demoCommitments);
  }, [loadDemoCommitments, persistSession]);

  const handleLogout = useCallback(async () => {
    try {
      if (
        sessionRef.current?.mode === 'api' &&
        sessionRef.current.accessToken
      ) {
        await apiRequest(
          '/auth/logout',
          {
            method: 'POST',
          },
          sessionRef.current,
        );
      }
    } catch (error) {
      setDashboardError(toErrorMessage(error));
    } finally {
      await persistSession(null);
      setCommitments([]);
      setAuthenticating(false);
      setAddModalVisible(false);
    }
  }, [apiRequest, persistSession]);

  const openGoogleSignIn = useCallback(async () => {
    setAuthError(null);
    setDashboardError(null);
    setAuthenticating(true);

    try {
      await Linking.openURL(buildGoogleAuthUrl());
    } catch (error) {
      setAuthenticating(false);
      setAuthError(toErrorMessage(error));
    }
  }, []);

  const closeCommitmentModal = useCallback(() => {
    setAddModalVisible(false);
    setEditingCommitment(null);
    setForm(defaultCommitmentForm());
  }, []);

  const openAddCommitmentModal = useCallback(() => {
    setEditingCommitment(null);
    setForm(defaultCommitmentForm());
    setAddModalVisible(true);
  }, []);

  const openEditCommitmentModal = useCallback((commitment: Commitment) => {
    setEditingCommitment(commitment);
    setForm({
      title: commitment.title,
      amount: commitment.amount.toFixed(2),
      category: commitment.category ?? '',
    });
    setAddModalVisible(true);
  }, []);

  const handleDeleteCommitment = useCallback(
    async (commitment: Commitment) => {
      setDashboardError(null);

      try {
        if (sessionRef.current?.mode === 'demo') {
          const currentCommitments = await loadDemoCommitments();
          await persistDemoCommitments(
            currentCommitments.filter(item => item.id !== commitment.id),
          );
          return;
        }

        await apiRequest(`/commitments/${commitment.id}`, {
          method: 'DELETE',
        });
        await fetchCommitments();
      } catch (error) {
        setDashboardError(toErrorMessage(error));
      }
    },
    [apiRequest, fetchCommitments, loadDemoCommitments, persistDemoCommitments],
  );

  const confirmDeleteCommitment = useCallback(
    (commitment: Commitment) => {
      Alert.alert(
        'Delete commitment',
        `Delete ${commitment.title} from your recurring list?`,
        [
          {
            text: 'Cancel',
            style: 'cancel',
          },
          {
            text: 'Delete',
            style: 'destructive',
            onPress: () => {
              handleDeleteCommitment(commitment).catch(error => {
                setDashboardError(toErrorMessage(error));
              });
            },
          },
        ],
      );
    },
    [handleDeleteCommitment],
  );

  const handleSaveCommitment = useCallback(async () => {
    const trimmedTitle = form.title.trim();
    const trimmedCategory = form.category.trim();
    const amountValue = Number(form.amount);

    if (!trimmedTitle) {
      Alert.alert('Missing title', 'Please enter a title for your commitment.');
      return;
    }

    if (!Number.isFinite(amountValue) || amountValue <= 0) {
      Alert.alert('Invalid amount', 'Please enter a positive amount.');
      return;
    }

    setSubmittingCommitment(true);
    setDashboardError(null);

    try {
      if (sessionRef.current?.mode === 'demo') {
        const now = new Date().toISOString();
        const demoCommitment: Commitment = {
          id:
            editingCommitment?.id ??
            `demo-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          user_id: sessionRef.current.user.id,
          title: trimmedTitle,
          amount: amountValue,
          paid_amount: editingCommitment?.paid_amount ?? 0,
          due_date: getCurrentMonthStartIso(),
          status: editingCommitment?.status ?? 'pending',
          category: trimmedCategory || null,
          created_at: editingCommitment?.created_at ?? now,
          updated_at: now,
        };
        const currentCommitments = await loadDemoCommitments();
        const nextCommitments = editingCommitment
          ? currentCommitments.map(item =>
              item.id === editingCommitment.id ? demoCommitment : item,
            )
          : [demoCommitment, ...currentCommitments];
        await persistDemoCommitments(nextCommitments);
        closeCommitmentModal();
        return;
      }

      await apiRequest(
        editingCommitment
          ? `/commitments/${editingCommitment.id}`
          : '/commitments',
        {
          method: editingCommitment ? 'PUT' : 'POST',
          body: JSON.stringify({
            title: trimmedTitle,
            amount: amountValue,
            ...(trimmedCategory ? { category: trimmedCategory } : {}),
          }),
        },
      );

      closeCommitmentModal();
      await fetchCommitments();
    } catch (error) {
      setDashboardError(toErrorMessage(error));
    } finally {
      setSubmittingCommitment(false);
    }
  }, [
    apiRequest,
    closeCommitmentModal,
    editingCommitment,
    fetchCommitments,
    form,
    loadDemoCommitments,
    persistDemoCommitments,
  ]);

  const playPaidSound = useCallback(async () => {
    await new Promise<void>(resolve => {
      let clip: Sound | null = null;

      clip = new Sound(PAID_SOUND, error => {
        if (error) {
          clip?.release();
          resolve();
          return;
        }

        clip?.setVolume(0.95);
        clip?.play(() => {
          clip?.release();
          resolve();
        });
      });
    });
  }, []);

  const handleMarkAsPaid = useCallback(
    async (commitment: Commitment) => {
      if (isCommitmentPaid(commitment)) {
        Alert.alert(
          'Already paid',
          'This commitment has already been marked as paid.',
        );
        return;
      }

      const amountToPay = Math.max(
        commitment.amount - commitment.paid_amount,
        0,
      );

      if (amountToPay <= 0) {
        Alert.alert(
          'Nothing left to pay',
          'This commitment is already fully covered.',
        );
        return;
      }

      setPayingCommitmentId(commitment.id);
      setDashboardError(null);

      try {
        if (sessionRef.current?.mode === 'demo') {
          const now = new Date().toISOString();
          const currentCommitments = await loadDemoCommitments();
          const updatedCommitments = currentCommitments.map(item =>
            item.id === commitment.id
              ? {
                  ...item,
                  paid_amount: item.amount,
                  status: 'completed' as const,
                  updated_at: now,
                }
              : item,
          );

          await persistDemoCommitments(updatedCommitments);
          await playPaidSound();
          return;
        }

        await apiRequest(`/commitments/${commitment.id}/payments`, {
          method: 'POST',
          body: JSON.stringify({
            amount: amountToPay,
            payment_date: new Date().toISOString(),
            method: 'digital_wallet',
            status: 'completed',
            notes: `Marked as paid from the PayCycle app on ${formatDateTime(
              new Date().toISOString(),
            )}.`,
          }),
        });

        await Promise.all([playPaidSound(), fetchCommitments()]);
      } catch (error) {
        setDashboardError(toErrorMessage(error));
      } finally {
        setPayingCommitmentId(null);
      }
    },
    [
      apiRequest,
      fetchCommitments,
      loadDemoCommitments,
      persistDemoCommitments,
      playPaidSound,
    ],
  );

  if (booting) {
    return (
      <SafeAreaView
        edges={['top', 'right', 'bottom', 'left']}
        style={styles.safeArea}
      >
        <View style={styles.centeredState}>
          <ActivityIndicator size="large" color="#2563eb" />
          <Text style={styles.stateTitle}>Loading PayCycle</Text>
          <Text style={styles.stateSubtitle}>
            Preparing your monthly commitment dashboard.
          </Text>
        </View>
      </SafeAreaView>
    );
  }

  if (!session) {
    return (
      <SafeAreaView
        edges={['top', 'right', 'bottom', 'left']}
        style={styles.safeArea}
      >
        <View style={authScreenStyle}>
          <Image source={APP_LOGO} style={styles.brandLogo} />
          <Text style={styles.brandName}>PayCycle</Text>
          <Text style={styles.heroTitle}>
            Track your monthly commitments with confidence.
          </Text>
          <Text style={styles.heroCopy}>
            Sign in with Google to see this month&apos;s commitments, add new
            ones, and mark them as paid with a satisfying chime.
          </Text>
          {authError ? (
            <View style={styles.authErrorCard}>
              <Text style={styles.errorBannerTitle}>Login failed</Text>
              <Text style={styles.errorBannerText}>{authError}</Text>
            </View>
          ) : null}
          <Pressable style={styles.primaryButton} onPress={openGoogleSignIn}>
            <Text style={styles.primaryButtonText}>Continue with Google</Text>
          </Pressable>
          {authenticating ? (
            <View style={styles.inlineLoader}>
              <ActivityIndicator color="#2563eb" />
              <Text style={styles.modalHelperText}>
                Finish Google sign-in in your browser. PayCycle will reopen
                automatically.
              </Text>
            </View>
          ) : null}
          <Pressable
            style={[styles.secondaryButton, styles.demoButton]}
            onPress={() => {
              handleTemporaryBypass();
            }}
          >
            <Text style={styles.secondaryButtonText}>
              Temporary bypass login
            </Text>
          </Pressable>
          <Text style={styles.authHint}>
            Google sign-in opens in your browser and returns to PayCycle when
            it finishes.
          </Text>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView
      edges={['top', 'right', 'bottom', 'left']}
      style={styles.safeArea}
    >
      <ScrollView
        contentContainerStyle={dashboardContentStyle}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              fetchCommitments({ refresh: true });
            }}
            tintColor="#2563eb"
          />
        }
      >
        <View style={styles.headerCard}>
          <View style={styles.headerRow}>
            <View style={styles.headerCopy}>
              <Text style={styles.overline}>PayCycle</Text>
              <Text style={styles.headerTitle}>
                {formatMonthYear(new Date())}
              </Text>
            </View>
            {session.user.avatar_url ? (
              <Image
                source={{ uri: session.user.avatar_url }}
                style={styles.avatar}
              />
            ) : (
              <View style={styles.avatarFallback}>
                <Text style={styles.avatarFallbackText}>
                  {getInitials(session.user.name)}
                </Text>
              </View>
            )}
          </View>
          {/* <View style={styles.profileRow}>
            <Text style={styles.welcomeText}>{session.user.name}</Text>
            <Text style={styles.emailText}>{session.user.email}</Text>
          </View> */}
          {session.mode === 'demo' ? (
            <Text style={styles.demoModeText}>
              Demo mode. Commitments are stored locally on this device.
            </Text>
          ) : null}
        </View>

        {dashboardError ? (
          <View style={styles.errorBanner}>
            <Text style={styles.errorBannerTitle}>
              Something needs attention
            </Text>
            <Text style={styles.errorBannerText}>{dashboardError}</Text>
          </View>
        ) : null}

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Summary</Text>
          <View style={styles.summaryGrid}>
            <SummaryItem
              label="Commitments"
              value={`${summary.count}`}
              accentColor="#2563eb"
            />
            <SummaryItem
              label="Paid"
              value={formatCurrency(summary.paidAmount)}
              accentColor="#16a34a"
            />
            <SummaryItem
              label="Remaining"
              value={formatCurrency(summary.remainingAmount)}
              accentColor="#f97316"
            />
            <SummaryItem
              label="Total planned"
              value={formatCurrency(summary.totalAmount)}
              accentColor="#7c3aed"
            />
          </View>
          <Text style={styles.summaryFootnote}>
            {summary.paidCount}/{summary.count} paid this month.
          </Text>
        </View>

        <View style={styles.section}>
          <View style={styles.sectionHeaderRow}>
            <Text style={styles.sectionTitle}>List</Text>
            {loadingCommitments ? <ActivityIndicator color="#2563eb" /> : null}
          </View>
          {monthlyCommitments.length === 0 ? (
            <View style={styles.emptyCard}>
              <Text style={styles.emptyTitle}>
                No recurring commitments yet.
              </Text>
              <Text style={styles.emptyCopy}>
                Add one and PayCycle will bill it again on the 1st of every
                month.
              </Text>
            </View>
          ) : (
            monthlyCommitments.map(commitment => {
              const remainingAmount = Math.max(
                commitment.amount - commitment.paid_amount,
                0,
              );
              const isBusy = payingCommitmentId === commitment.id;
              const paid = isCommitmentPaid(commitment);

              return (
                <SwipeableCommitmentCard
                  key={commitment.id}
                  commitment={commitment}
                  isBusy={isBusy}
                  paid={paid}
                  onEdit={openEditCommitmentModal}
                  onLongSwipeDelete={confirmDeleteCommitment}
                  onPress={() => {
                    handleMarkAsPaid(commitment);
                  }}
                >
                  <View style={styles.commitmentTopRow}>
                    <View style={styles.commitmentCopy}>
                      <Text style={styles.commitmentTitle}>
                        {commitment.title}
                      </Text>
                      <Text style={styles.commitmentMeta}>
                        {commitment.category ? `${commitment.category} • ` : ''}
                        Renews on the 1st of every month
                      </Text>
                    </View>
                    <View
                      style={[
                        styles.statusPill,
                        paid ? styles.statusPillPaid : styles.statusPillPending,
                      ]}
                    >
                      <Text
                        style={[
                          styles.statusPillText,
                          paid
                            ? styles.statusPillTextPaid
                            : styles.statusPillTextPending,
                        ]}
                      >
                        {paid ? 'Paid' : 'Tap to pay'}
                      </Text>
                    </View>
                  </View>
                  <View style={styles.amountRow}>
                    <View>
                      <Text style={styles.amountLabel}>Total</Text>
                      <Text style={styles.amountValue}>
                        {formatCurrency(commitment.amount)}
                      </Text>
                    </View>
                    <View>
                      <Text style={styles.amountLabel}>Paid</Text>
                      <Text style={styles.amountValue}>
                        {formatCurrency(commitment.paid_amount)}
                      </Text>
                    </View>
                    <View>
                      <Text style={styles.amountLabel}>Remaining</Text>
                      <Text style={styles.amountValue}>
                        {formatCurrency(remainingAmount)}
                      </Text>
                    </View>
                  </View>
                  {isBusy ? (
                    <View style={styles.inlineLoader}>
                      <ActivityIndicator color="#16a34a" />
                      <Text style={styles.inlineLoaderText}>
                        Marking commitment as paid...
                      </Text>
                    </View>
                  ) : null}
                </SwipeableCommitmentCard>
              );
            })
          )}
        </View>

        <View style={styles.logoutSection}>
          <Pressable
            style={[styles.secondaryButton, styles.logoutButton]}
            onPress={() => {
              handleLogout();
            }}
          >
            <Text style={styles.secondaryButtonText}>Logout</Text>
          </Pressable>
        </View>
      </ScrollView>

      <Pressable
        accessibilityHint="Open the add commitment form"
        accessibilityLabel="Add commitment"
        accessibilityRole="button"
        onPress={openAddCommitmentModal}
        style={[
          styles.fab,
          {
            bottom: insets.bottom + 18,
          },
        ]}
      >
        <Text style={styles.fabPlus}>+</Text>
      </Pressable>

      <AddCommitmentModal
        editing={Boolean(editingCommitment)}
        form={form}
        onChange={setForm}
        onClose={closeCommitmentModal}
        onSubmit={() => {
          handleSaveCommitment();
        }}
        submitting={submittingCommitment}
        visible={addModalVisible}
      />
    </SafeAreaView>
  );
}

function AddCommitmentModal({
  visible,
  submitting,
  editing,
  form,
  onChange,
  onClose,
  onSubmit,
}: {
  visible: boolean;
  submitting: boolean;
  editing: boolean;
  form: CreateCommitmentForm;
  onChange: React.Dispatch<React.SetStateAction<CreateCommitmentForm>>;
  onClose: () => void;
  onSubmit: () => void;
}) {
  const insets = useSafeAreaInsets();

  return (
    <Modal
      animationType="slide"
      visible={visible}
      onRequestClose={onClose}
      statusBarTranslucent
      transparent
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={[
          styles.overlay,
          {
            paddingTop: insets.top + 12,
            paddingBottom: insets.bottom + 12,
          },
        ]}
      >
        <View style={styles.sheet}>
          <View style={styles.sheetHeader}>
            <View>
              <Text style={styles.modalTitle}>
                {editing ? 'Edit commitment' : 'New commitment'}
              </Text>
              <Text style={styles.modalSubtitle}>
                {editing
                  ? 'Update this recurring monthly item.'
                  : 'Add a monthly item to your dashboard.'}
              </Text>
            </View>
            <Pressable onPress={onClose}>
              <Text style={styles.modalCloseText}>Close</Text>
            </Pressable>
          </View>

          <ScrollView
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            <FieldLabel label="Title" />
            <TextInput
              placeholder="Netflix subscription"
              placeholderTextColor="#94a3b8"
              style={styles.input}
              value={form.title}
              onChangeText={value =>
                onChange(current => ({ ...current, title: value }))
              }
            />

            <FieldLabel label="Amount" />
            <TextInput
              keyboardType="decimal-pad"
              placeholder="89.90"
              placeholderTextColor="#94a3b8"
              style={styles.input}
              value={form.amount}
              onChangeText={value =>
                onChange(current => ({ ...current, amount: value }))
              }
            />

            <FieldLabel label="Category" />
            <TextInput
              autoCapitalize="words"
              placeholder="Utilities"
              placeholderTextColor="#94a3b8"
              style={styles.input}
              value={form.category}
              onChangeText={value =>
                onChange(current => ({ ...current, category: value }))
              }
            />
          </ScrollView>

          <Pressable
            disabled={submitting}
            style={[
              styles.primaryButton,
              submitting ? styles.disabledButton : null,
            ]}
            onPress={onSubmit}
          >
            {submitting ? (
              <ActivityIndicator color="#ffffff" />
            ) : (
              <Text style={styles.primaryButtonText}>
                {editing ? 'Save changes' : 'Save commitment'}
              </Text>
            )}
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function SwipeableCommitmentCard({
  commitment,
  paid,
  isBusy,
  onPress,
  onEdit,
  onLongSwipeDelete,
  children,
}: {
  commitment: Commitment;
  paid: boolean;
  isBusy: boolean;
  onPress: () => void;
  onEdit: (commitment: Commitment) => void;
  onLongSwipeDelete: (commitment: Commitment) => void;
  children: React.ReactNode;
}) {
  const translateX = useRef(new Animated.Value(0)).current;
  const [actionsOpen, setActionsOpen] = useState(false);
  const [cardWidth, setCardWidth] = useState(0);

  const animateTo = useCallback(
    (value: number, onComplete?: () => void) => {
      Animated.spring(translateX, {
        toValue: value,
        useNativeDriver: true,
        bounciness: 0,
      }).start(() => {
        onComplete?.();
      });
    },
    [translateX],
  );

  const closeActions = useCallback(() => {
    setActionsOpen(false);
    animateTo(0);
  }, [animateTo]);

  useEffect(() => {
    closeActions();
  }, [
    closeActions,
    commitment.id,
    commitment.updated_at,
    commitment.paid_amount,
    commitment.status,
  ]);

  const maxSwipeDistance = Math.max(
    SWIPE_DELETE_TRIGGER_DISTANCE,
    Math.min(cardWidth * 0.75, 220),
  );

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_event, gestureState) =>
          Math.abs(gestureState.dx) > 12 &&
          Math.abs(gestureState.dx) > Math.abs(gestureState.dy),
        onPanResponderMove: (_event, gestureState) => {
          const clamped = Math.max(
            -maxSwipeDistance,
            Math.min(0, gestureState.dx),
          );
          translateX.setValue(clamped);
        },
        onPanResponderRelease: (_event, gestureState) => {
          if (gestureState.dx <= -SWIPE_DELETE_TRIGGER_DISTANCE) {
            closeActions();
            onLongSwipeDelete(commitment);
            return;
          }

          if (gestureState.dx <= -SWIPE_ACTION_REVEAL_DISTANCE) {
            setActionsOpen(true);
            animateTo(-SWIPE_ACTION_REVEAL_DISTANCE);
            return;
          }

          closeActions();
        },
        onPanResponderTerminate: closeActions,
      }),
    [
      animateTo,
      closeActions,
      commitment,
      maxSwipeDistance,
      onLongSwipeDelete,
      translateX,
    ],
  );

  return (
    <View
      onLayout={event => {
        setCardWidth(event.nativeEvent.layout.width);
      }}
      style={styles.swipeContainer}
    >
      <View style={styles.swipeActionRail}>
        <Text style={styles.deleteSwipeHint}>Long swipe to delete</Text>
        <Pressable
          onPress={() => {
            onEdit(commitment);
            closeActions();
          }}
          style={styles.editActionButton}
        >
          <Text style={styles.editActionButtonText}>Edit</Text>
        </Pressable>
      </View>
      <Animated.View
        {...panResponder.panHandlers}
        style={{
          transform: [{ translateX }],
        }}
      >
        <Pressable
          onPress={() => {
            if (actionsOpen) {
              closeActions();
              return;
            }

            onPress();
          }}
          style={({ pressed }) => [
            styles.commitmentCard,
            paid ? styles.commitmentCardPaid : null,
            pressed && !paid && !isBusy ? styles.commitmentCardPressed : null,
          ]}
        >
          {children}
        </Pressable>
      </Animated.View>
    </View>
  );
}

function SummaryItem({ label, value, accentColor }: SummaryItemProps) {
  return (
    <View style={styles.summaryCard}>
      <View style={[styles.summaryAccent, { backgroundColor: accentColor }]} />
      <Text style={styles.summaryLabel}>{label}</Text>
      <Text style={styles.summaryValue}>{value}</Text>
    </View>
  );
}

function FieldLabel({ label }: { label: string }) {
  return <Text style={styles.fieldLabel}>{label}</Text>;
}

function sortCommitments(commitments: Commitment[]) {
  return [...commitments].sort((left, right) =>
    left.title.localeCompare(right.title),
  );
}

function isCommitmentPaid(commitment: Commitment) {
  return (
    commitment.status === 'completed' ||
    commitment.paid_amount >= commitment.amount
  );
}

function formatCurrency(amount: number) {
  return new Intl.NumberFormat('en-MY', {
    style: 'currency',
    currency: 'MYR',
    minimumFractionDigits: 2,
  }).format(amount);
}

function formatMonthYear(date: Date) {
  return new Intl.DateTimeFormat('en-US', {
    month: 'long',
    year: 'numeric',
  }).format(date);
}

function formatDateTime(dateString: string) {
  return new Intl.DateTimeFormat('en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(dateString));
}

function toStoredSession(payload: AuthResponse): StoredSession {
  return {
    mode: 'api',
    accessToken: payload.access_token,
    refreshToken: payload.refresh_token,
    tokenType: payload.token_type,
    expiresIn: payload.expires_in,
    user: payload.user,
  };
}

async function getErrorMessage(response: Response) {
  const text = await response.text();
  const payload = safelyParseJson(text);
  const payloadMessage = getPayloadErrorMessage(payload);

  if (payloadMessage) {
    return payloadMessage;
  }

  if (text.trim()) {
    return text;
  }

  return `Request failed with status ${response.status}.`;
}

function toErrorMessage(error: unknown) {
  if (error instanceof Error) {
    return error.message;
  }

  return 'Something went wrong. Please try again.';
}

function getInitials(name: string) {
  return name
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map(part => part[0]?.toUpperCase() ?? '')
    .join('');
}

function createDemoSession(): StoredSession {
  return {
    mode: 'demo',
    accessToken: '',
    refreshToken: '',
    tokenType: 'Demo',
    expiresIn: 0,
    user: {
      id: 'demo-user',
      email: 'demo@paycycle.local',
      name: 'Demo User',
      avatar_url: null,
    },
  };
}

function createInitialDemoCommitments(): Commitment[] {
  return [
    createDemoCommitment({
      id: 'demo-rent',
      title: 'Monthly Rent',
      amount: 1450,
      paid_amount: 0,
      category: 'Housing',
    }),
    createDemoCommitment({
      id: 'demo-groceries',
      title: 'Groceries Budget',
      amount: 450,
      paid_amount: 180,
      category: 'Living',
    }),
    createDemoCommitment({
      id: 'demo-netflix',
      title: 'Netflix Subscription',
      amount: 55,
      paid_amount: 55,
      category: 'Entertainment',
      status: 'completed',
    }),
  ];
}

function createDemoCommitment({
  id,
  title,
  amount,
  paid_amount,
  category,
  status,
}: {
  id: string;
  title: string;
  amount: number;
  paid_amount: number;
  category: string;
  status?: CommitmentStatus;
}): Commitment {
  const timestamp = new Date().toISOString();

  return {
    id,
    user_id: 'demo-user',
    title,
    amount,
    paid_amount,
    due_date: getCurrentMonthStartIso(),
    status: status ?? (paid_amount >= amount ? 'completed' : 'pending'),
    category,
    created_at: timestamp,
    updated_at: timestamp,
  };
}

function getCurrentMonthStartIso(now = new Date()) {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0),
  ).toISOString();
}

function normalizeDemoCommitmentForCurrentMonth(
  commitment: Commitment,
): Commitment {
  const hasCurrentMonthActivity = isDateInCurrentMonth(commitment.updated_at);
  const paidAmount = hasCurrentMonthActivity ? commitment.paid_amount : 0;

  return {
    ...commitment,
    due_date: getCurrentMonthStartIso(),
    paid_amount: paidAmount,
    status: paidAmount >= commitment.amount ? 'completed' : 'pending',
  };
}

function isDateInCurrentMonth(dateString: string) {
  const value = new Date(dateString);
  const now = new Date();

  return (
    value.getUTCFullYear() === now.getUTCFullYear() &&
    value.getUTCMonth() === now.getUTCMonth()
  );
}

function buildGoogleAuthUrl() {
  const url = new URL('/auth/google', API_BASE_URL);
  url.searchParams.set('redirect_to', APP_AUTH_REDIRECT_URI);
  return url.toString();
}

function parseAuthCallbackUrl(url: string):
  | { type: 'success'; payload: AuthResponse }
  | { type: 'error'; message: string }
  | null {
  if (!url.startsWith(APP_AUTH_REDIRECT_URI)) {
    return null;
  }

  let parsedUrl: URL;

  try {
    parsedUrl = new URL(url);
  } catch {
    return {
      type: 'error',
      message: 'PayCycle received an invalid sign-in callback.',
    };
  }

  const errorMessage = parsedUrl.searchParams.get('error_description');
  if (errorMessage) {
    return {
      type: 'error',
      message: errorMessage,
    };
  }

  const accessToken = parsedUrl.searchParams.get('access_token');
  const refreshToken = parsedUrl.searchParams.get('refresh_token');
  const tokenType = parsedUrl.searchParams.get('token_type');
  const expiresIn = Number(parsedUrl.searchParams.get('expires_in'));
  const userId = parsedUrl.searchParams.get('user_id');
  const userEmail = parsedUrl.searchParams.get('user_email');
  const userName = parsedUrl.searchParams.get('user_name');

  if (
    !accessToken ||
    !refreshToken ||
    !tokenType ||
    !Number.isFinite(expiresIn) ||
    expiresIn <= 0 ||
    !userId ||
    !userEmail ||
    !userName
  ) {
    return {
      type: 'error',
      message: 'PayCycle did not receive a complete sign-in response.',
    };
  }

  return {
    type: 'success',
    payload: {
      access_token: accessToken,
      refresh_token: refreshToken,
      token_type: tokenType,
      expires_in: expiresIn,
      user: {
        id: userId,
        email: userEmail,
        name: userName,
        avatar_url: parsedUrl.searchParams.get('user_avatar_url'),
        created_at: parsedUrl.searchParams.get('user_created_at') ?? undefined,
        updated_at: parsedUrl.searchParams.get('user_updated_at') ?? undefined,
      },
    },
  };
}

function safelyParseJson(rawValue: string) {
  try {
    return JSON.parse(rawValue);
  } catch {
    return null;
  }
}

function getPayloadErrorMessage(payload: unknown) {
  if (!payload || typeof payload !== 'object') {
    return null;
  }

  const errorValue = (payload as { error?: { message?: unknown } }).error
    ?.message;
  return typeof errorValue === 'string' ? errorValue : null;
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: '#f5f7fb',
  },
  centeredState: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  stateTitle: {
    marginTop: 16,
    fontSize: 24,
    fontWeight: '700',
    color: '#0f172a',
  },
  stateSubtitle: {
    marginTop: 8,
    fontSize: 15,
    lineHeight: 22,
    textAlign: 'center',
    color: '#475569',
  },
  authScreen: {
    flex: 1,
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  brandLogo: {
    alignSelf: 'center',
    width: 108,
    height: 108,
    marginBottom: 24,
  },
  brandName: {
    marginBottom: 10,
    fontSize: 22,
    fontWeight: '800',
    textAlign: 'center',
    color: '#0f172a',
  },
  heroTitle: {
    fontSize: 32,
    lineHeight: 38,
    fontWeight: '800',
    textAlign: 'center',
    color: '#0f172a',
  },
  heroCopy: {
    marginTop: 14,
    fontSize: 16,
    lineHeight: 24,
    textAlign: 'center',
    color: '#475569',
  },
  authHint: {
    marginTop: 14,
    fontSize: 13,
    lineHeight: 20,
    textAlign: 'center',
    color: '#64748b',
  },
  demoButton: {
    marginTop: 12,
  },
  primaryButton: {
    marginTop: 28,
    minHeight: 54,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#2563eb',
    paddingHorizontal: 18,
  },
  primaryButtonSmall: {
    minHeight: 48,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#2563eb',
    paddingHorizontal: 18,
  },
  primaryButtonText: {
    fontSize: 15,
    fontWeight: '700',
    color: '#ffffff',
  },
  secondaryButton: {
    minHeight: 48,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#e2e8f0',
    paddingHorizontal: 18,
  },
  secondaryButtonText: {
    fontSize: 15,
    fontWeight: '700',
    color: '#0f172a',
  },
  scrollContent: {
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 40,
  },
  headerCard: {
    borderRadius: 22,
    backgroundColor: '#ffffff',
    padding: 16,
    shadowColor: '#0f172a',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.05,
    shadowRadius: 18,
    elevation: 2,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 12,
  },
  headerCopy: {
    flex: 1,
  },
  overline: {
    fontSize: 13,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 1.4,
    color: '#2563eb',
  },
  headerTitle: {
    marginTop: 6,
    fontSize: 24,
    fontWeight: '800',
    color: '#0f172a',
  },
  headerSubtitle: {
    marginTop: 4,
    fontSize: 13,
    lineHeight: 18,
    color: '#475569',
  },
  profileRow: {
    marginTop: 12,
    gap: 2,
  },
  avatar: {
    width: 48,
    height: 48,
    borderRadius: 16,
    backgroundColor: '#dbeafe',
  },
  avatarFallback: {
    width: 48,
    height: 48,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#dbeafe',
  },
  avatarFallbackText: {
    fontSize: 18,
    fontWeight: '800',
    color: '#1d4ed8',
  },
  welcomeText: {
    fontSize: 17,
    fontWeight: '700',
    color: '#0f172a',
  },
  emailText: {
    fontSize: 13,
    color: '#64748b',
  },
  demoModeText: {
    marginTop: 8,
    fontSize: 12,
    lineHeight: 17,
    color: '#1d4ed8',
  },
  errorBanner: {
    marginTop: 14,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#fecaca',
    backgroundColor: '#fff1f2',
    padding: 14,
  },
  errorBannerTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: '#b91c1c',
  },
  errorBannerText: {
    marginTop: 4,
    fontSize: 14,
    lineHeight: 20,
    color: '#991b1b',
  },
  section: {
    marginTop: 18,
  },
  logoutSection: {
    marginTop: 24,
    marginBottom: 88,
    alignItems: 'center',
  },
  logoutButton: {
    alignSelf: 'stretch',
  },
  sectionTitle: {
    fontSize: 19,
    fontWeight: '800',
    color: '#0f172a',
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  summaryGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    marginTop: 10,
  },
  summaryCard: {
    width: '47%',
    minHeight: 94,
    borderRadius: 18,
    backgroundColor: '#ffffff',
    padding: 14,
    shadowColor: '#0f172a',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.04,
    shadowRadius: 16,
    elevation: 2,
  },
  summaryAccent: {
    width: 32,
    height: 5,
    borderRadius: 999,
  },
  summaryLabel: {
    marginTop: 12,
    fontSize: 12,
    color: '#64748b',
  },
  summaryValue: {
    marginTop: 6,
    fontSize: 20,
    fontWeight: '800',
    color: '#0f172a',
  },
  summaryFootnote: {
    marginTop: 10,
    fontSize: 12,
    color: '#475569',
  },
  emptyCard: {
    marginTop: 10,
    borderRadius: 18,
    backgroundColor: '#ffffff',
    padding: 16,
  },
  emptyTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: '#0f172a',
  },
  emptyCopy: {
    marginTop: 6,
    fontSize: 13,
    lineHeight: 18,
    color: '#64748b',
  },
  swipeContainer: {
    marginTop: 10,
  },
  swipeActionRail: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    borderRadius: 18,
    backgroundColor: '#eff6ff',
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  deleteSwipeHint: {
    fontSize: 12,
    fontWeight: '700',
    color: '#b91c1c',
  },
  editActionButton: {
    minWidth: 92,
    minHeight: 44,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#2563eb',
    paddingHorizontal: 16,
  },
  editActionButtonText: {
    fontSize: 14,
    fontWeight: '800',
    color: '#ffffff',
  },
  commitmentCard: {
    borderRadius: 18,
    backgroundColor: '#ffffff',
    padding: 14,
    shadowColor: '#0f172a',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.04,
    shadowRadius: 16,
    elevation: 2,
  },
  commitmentCardPressed: {
    transform: [{ scale: 0.99 }],
  },
  commitmentCardPaid: {
    borderWidth: 1,
    borderColor: '#bbf7d0',
    backgroundColor: '#f0fdf4',
  },
  commitmentTopRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 10,
  },
  commitmentCopy: {
    flex: 1,
  },
  commitmentTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: '#0f172a',
  },
  commitmentMeta: {
    marginTop: 4,
    fontSize: 12,
    color: '#64748b',
  },
  statusPill: {
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  statusPillPending: {
    backgroundColor: '#dbeafe',
  },
  statusPillPaid: {
    backgroundColor: '#dcfce7',
  },
  statusPillText: {
    fontSize: 11,
    fontWeight: '700',
  },
  statusPillTextPending: {
    color: '#1d4ed8',
  },
  statusPillTextPaid: {
    color: '#15803d',
  },
  commitmentDescription: {
    marginTop: 10,
    fontSize: 13,
    lineHeight: 18,
    color: '#334155',
  },
  amountRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 14,
    gap: 8,
  },
  amountLabel: {
    fontSize: 12,
    color: '#64748b',
  },
  amountValue: {
    marginTop: 2,
    fontSize: 14,
    fontWeight: '700',
    color: '#0f172a',
  },
  inlineLoader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 16,
  },
  inlineLoaderText: {
    fontSize: 12,
    color: '#15803d',
  },
  fab: {
    position: 'absolute',
    right: 20,
    width: 62,
    height: 62,
    borderRadius: 31,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#2563eb',
    shadowColor: '#0f172a',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.18,
    shadowRadius: 18,
    elevation: 8,
  },
  fabPlus: {
    marginTop: -2,
    fontSize: 34,
    lineHeight: 34,
    fontWeight: '400',
    color: '#ffffff',
  },
  modalSafeArea: {
    flex: 1,
    backgroundColor: '#f8fafc',
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    paddingHorizontal: 20,
    paddingTop: 8,
    paddingBottom: 16,
  },
  modalTitle: {
    fontSize: 22,
    fontWeight: '800',
    color: '#0f172a',
  },
  modalSubtitle: {
    marginTop: 4,
    fontSize: 14,
    color: '#64748b',
  },
  modalCloseText: {
    fontSize: 15,
    fontWeight: '700',
    color: '#2563eb',
  },
  authErrorCard: {
    marginHorizontal: 20,
    marginBottom: 12,
    borderRadius: 18,
    backgroundColor: '#fff1f2',
    borderWidth: 1,
    borderColor: '#fecaca',
    padding: 14,
  },
  webViewCard: {
    flex: 1,
    overflow: 'hidden',
    borderRadius: 24,
    backgroundColor: '#ffffff',
  },
  webViewShell: {
    flex: 1,
    paddingHorizontal: 16,
  },
  webView: {
    flex: 1,
    borderRadius: 24,
  },
  modalHelperText: {
    paddingHorizontal: 20,
    paddingTop: 14,
    paddingBottom: 8,
    fontSize: 13,
    color: '#64748b',
  },
  overlay: {
    flex: 1,
    justifyContent: 'flex-start',
    backgroundColor: 'rgba(15, 23, 42, 0.35)',
    padding: 12,
  },
  sheet: {
    marginTop: 72,
    maxHeight: '78%',
    borderRadius: 28,
    backgroundColor: '#ffffff',
    padding: 20,
  },
  sheetHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: 8,
  },
  fieldLabel: {
    marginTop: 14,
    marginBottom: 8,
    fontSize: 14,
    fontWeight: '700',
    color: '#334155',
  },
  input: {
    minHeight: 52,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#f8fafc',
    paddingHorizontal: 16,
    fontSize: 15,
    color: '#0f172a',
  },
  multilineInput: {
    minHeight: 108,
    paddingTop: 14,
    paddingBottom: 14,
  },
  disabledButton: {
    opacity: 0.75,
  },
});

export default App;
