(* header
     keeps   its layout
*)
IF a THEN // why
    // inside
    b(); (* block *) c();
    // before else
ELSE
    // only a comment
END_IF
x := a // first
    + b // second
    // alone
    + c;
// the end