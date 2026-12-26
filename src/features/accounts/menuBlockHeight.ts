import {accountKnown,peekAccountView} from '../../runtime/account';

/** The heights of the profile menu's own parts (profile-switcher.css), so its first frame opens at its final size (ui/popup.ts): this window's profile, the faces, and what the account adds: the key to sign in, or Sign out. */
export const PROFILE_HEAD=62,PROFILE_FACES=92,PROFILE_KEY=54,PROFILE_ROW=30;
/** A private window shows the way in with its reason (a row and the divider). Nothing where the build has no accounts. */
export function accountBlockHeight(profileId:string,privateWindow:boolean):number{
 if(privateWindow)return 44+9;
 const view=peekAccountView();
 if(!accountKnown(profileId))return PROFILE_KEY;
 if(view.signedIn)return PROFILE_ROW;
 return view.signIn?PROFILE_KEY+(view.agent?PROFILE_ROW:0):0;
}
