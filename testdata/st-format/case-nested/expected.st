CASE a OF
    1:
        CASE b OF
            2,
            3: c();
            4: ;
        ELSE
            d();
        END_CASE

    // five
    5:
        e();
        // trailing
END_CASE;