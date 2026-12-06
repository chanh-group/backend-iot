import { GoogleAuth } from "google-auth-library";

export const createFcmAccessTokenProvider = (
  auth: Pick<GoogleAuth, "getAccessToken"> = new GoogleAuth({
    scopes: ["https://www.googleapis.com/auth/firebase.messaging"],
  }),
) => ({
  getAccessToken: async () => {
    const token = await auth.getAccessToken();
    if (!token) {
      throw new Error("Google ADC returned no access token for FCM");
    }
    return token;
  },
});
